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
