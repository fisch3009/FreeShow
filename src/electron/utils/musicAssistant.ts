import crypto from "crypto"
import http from "http"
import type { AddressInfo } from "net"
import os from "os"
import type { MediaCommand, MediaState, MusicAssistantConfig } from "../../types/Main"

// Remote control for a Music Assistant server (https://www.music-assistant.io)
// It uses the server's HTTP API: POST {url}/api  { command, args }  with a long-lived access token (Bearer)

const TIMEOUT_MS = 3000

function baseUrl(url: string) {
    let base = (url || "").trim().replace(/\/+$/, "")
    if (base && !/^https?:\/\//i.test(base)) base = "http://" + base
    return base
}

function isConfigured(cfg?: MusicAssistantConfig): cfg is MusicAssistantConfig {
    return !!cfg?.url && !!cfg?.token
}

async function api(cfg: MusicAssistantConfig, command: string, args: { [key: string]: any } = {}): Promise<any | null> {
    try {
        const res = await fetch(baseUrl(cfg.url) + "/api", {
            method: "POST",
            headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
            body: JSON.stringify({ command, args }),
            signal: AbortSignal.timeout(TIMEOUT_MS)
        })
        if (!res.ok) return null

        const text = await res.text()
        return text ? JSON.parse(text) : null
    } catch (err) {
        return null
    }
}

// the server reports image urls with its own (internal) address, so use the configured one
function fixImageUrl(cfg: MusicAssistantConfig, image: string | undefined) {
    if (!image) return undefined

    try {
        const base = new URL(baseUrl(cfg.url))
        const url = new URL(image)
        url.protocol = base.protocol
        url.host = base.host
        return url.toString()
    } catch (err) {
        return image
    }
}

function paletteColor(palette: any): string | undefined {
    const color = palette?.primary || palette?.accent
    if (!Array.isArray(color) || color.length < 3) return undefined
    return `rgba(${color[0]}, ${color[1]}, ${color[2]}, 0.2)`
}

export async function getMusicAssistantState(cfg?: MusicAssistantConfig): Promise<MediaState | null> {
    if (!isConfigured(cfg) || !cfg.playerId) return null

    const player = await api(cfg, "players/get", { player_id: cfg.playerId })
    const media = player?.current_media
    if (!media?.title) return null

    return {
        source: "music_assistant",
        isPlaying: player.playback_state === "playing",
        title: media.title,
        artist: media.artist || "",
        album: media.album || undefined,
        albumArt: fixImageUrl(cfg, media.image_url),
        positionSec: media.elapsed_time || 0,
        durationSec: media.duration || 0,
        volume: (player.volume_level ?? 100) / 100,
        platform: process.platform,
        bgColor: paletteColor(media.palette)
    }
}

export async function executeMusicAssistantCommand(cfg: MusicAssistantConfig | undefined, command: MediaCommand, value?: number): Promise<void> {
    if (!isConfigured(cfg) || !cfg.playerId) return

    const player_id = cfg.playerId
    if (command === "playpause") await api(cfg, "players/cmd/play_pause", { player_id })
    else if (command === "pause") await api(cfg, "players/cmd/pause", { player_id })
    else if (command === "next") await api(cfg, "players/cmd/next", { player_id })
    else if (command === "prev") await api(cfg, "players/cmd/previous", { player_id })
    else if (command === "seek" && value !== undefined) await api(cfg, "players/cmd/seek", { player_id, position: Math.round(value) })
    else if (command === "setVolume" && value !== undefined) await api(cfg, "players/cmd/volume_set", { player_id, volume_level: Math.round(Math.min(1, Math.max(0, value)) * 100) })
}

// start a playlist, album or track (Music Assistant uri) on the selected player
export async function playMusicAssistantMedia(cfg: MusicAssistantConfig | undefined, uri: string): Promise<boolean> {
    if (!isConfigured(cfg) || !cfg.playerId || !uri) return false

    await api(cfg, "player_queues/play_media", { queue_id: cfg.playerId, media: uri, option: "replace" })
    return true
}

// used in the settings to choose a player or favorite
export async function getMusicAssistantPlayers(cfg?: MusicAssistantConfig): Promise<{ id: string; name: string; available: boolean }[] | null> {
    if (!isConfigured(cfg)) return null

    const players = await api(cfg, "players/all")
    if (!Array.isArray(players)) return null

    return players.map((p: any) => ({ id: p.player_id, name: p.display_name || p.name || p.player_id, available: p.available !== false }))
}

export async function getMusicAssistantPlaylists(cfg?: MusicAssistantConfig): Promise<{ name: string; uri: string }[] | null> {
    if (!isConfigured(cfg)) return null

    const playlists = await api(cfg, "music/playlists/library_items", { limit: 500 })
    if (!Array.isArray(playlists)) return null

    return playlists.map((p: any) => ({ name: p.name, uri: p.uri }))
}

// SETUP (no manual token or address needed) //

export interface MusicAssistantServer {
    name: string
    url: string
    version?: string
}

// Music Assistant announces itself on the local network as "_mass._tcp" (the txt data holds its base_url)
export function serverFromService(service: { name?: string; host?: string; port?: number; addresses?: string[]; txt?: any }): MusicAssistantServer | null {
    const txt = service.txt || {}
    const address = (service.addresses || []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a))
    const url = (typeof txt.base_url === "string" && txt.base_url) || (address && service.port ? `http://${address}:${service.port}` : "")
    if (!url) return null

    return { name: (typeof txt.name === "string" && txt.name) || service.host || service.name || url, url, version: typeof txt.server_version === "string" ? txt.server_version : undefined }
}

// long-lived tokens (1 year) are not renewed automatically, but the one from the browser login is only valid for 30 days of inactivity
async function createLongLivedToken(url: string, loginToken: string): Promise<string> {
    const token = await api({ url, token: loginToken, playerId: "" }, "auth/token/create", { name: `FreeShow (${os.hostname()})` })
    return typeof token === "string" && token ? token : loginToken
}

function resultPage(success: boolean) {
    const message = success ? "Signed in to Music Assistant. You can close this window and return to FreeShow." : "Signing in to Music Assistant failed. Please go back to FreeShow and try again."
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>FreeShow</title></head><body style="font-family: sans-serif; text-align: center; margin-top: 20vh"><h2>FreeShow</h2><p>${message}</p></body></html>`
}

// Sign in through the browser: the user logs in on the Music Assistant login page and the server sends the access token back to a
// temporary local address (the same flow as other desktop apps). The user never has to create or copy a token.
export function loginMusicAssistant(url: string, openUrl: (target: string) => void, timeoutMs = 180000): Promise<string | null> {
    const base = baseUrl(url)
    if (!base) return Promise.resolve(null)

    return new Promise((resolve) => {
        const state = crypto.randomBytes(16).toString("hex")
        let finished = false

        const server = http.createServer(async (req, res) => {
            const requestUrl = new URL(req.url || "/", "http://127.0.0.1")
            // ignore anything that is not the redirect from our own login request (e.g. favicon, other pages in the browser)
            if (requestUrl.pathname !== "/callback" || requestUrl.searchParams.get("state") !== state) {
                res.writeHead(404).end()
                return
            }

            const code = requestUrl.searchParams.get("code")
            const token = code ? await createLongLivedToken(base, code) : null
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
            res.end(resultPage(!!token))
            finish(token)
        })

        const timer = setTimeout(() => finish(null), timeoutMs)

        function finish(token: string | null) {
            if (finished) return
            finished = true

            clearTimeout(timer)
            // let the response finish before closing
            setTimeout(() => {
                server.close()
                server.closeAllConnections?.()
            }, 500)
            resolve(token)
        }

        server.on("error", () => finish(null))
        // only reachable from this computer
        server.listen(0, "127.0.0.1", () => {
            const returnUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback?state=${state}`
            openUrl(`${base}/login?return_url=${encodeURIComponent(returnUrl)}&device_name=${encodeURIComponent("FreeShow")}`)
        })
    })
}
