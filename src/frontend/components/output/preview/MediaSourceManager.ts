import { get, writable } from "svelte/store"
import { Main } from "../../../../types/IPC/Main"
import type { MediaCommand, MediaState, MusicAssistantConfig } from "../../../../types/Main"
import { requestMain } from "../../../IPC/main"
import { wait } from "../../../utils/common"
import { musicAssistantData, special } from "../../../stores"

export const mediaState = writable<MediaState | null>(null)
export const mediaIsFading = writable(false)

let fetchInt: any
let progressInt: any
let unsubscribeState: (() => void) | null = null
let fetching = false
let lastFetched: MediaState | null = null
let lock = 0
let lastArt: string | null = null

export function initMediaSourceManager() {
    let currentInterval = 1000
    let lastUsed = Date.now()
    unsubscribeState = mediaState.subscribe((s) => {
        if (s && (s.isPlaying || s.positionSec > 0)) lastUsed = Date.now()
    })

    function scheduleFetch(interval: number) {
        clearInterval(fetchInt)
        fetchInt = setInterval(checkAndFetch, interval)
        currentInterval = interval
    }
    function checkAndFetch() {
        fetchState()
        // if used recently (less than 5 mins ago)
        const interval = Date.now() - lastUsed < 300000 ? 1000 : 3000
        if (interval !== currentInterval) scheduleFetch(interval)
    }

    scheduleFetch(1000)

    progressInt = setInterval(() => {
        mediaState.update((s) => (s?.isPlaying && s.positionSec < s.durationSec ? { ...s, positionSec: s.positionSec + 0.05 } : s))
    }, 50)
}

export function destroyMediaSourceManager() {
    clearInterval(fetchInt)
    clearInterval(progressInt)
    if (unsubscribeState) {
        unsubscribeState()
        unsubscribeState = null
    }
}

export function getMusicAssistantConfig(): MusicAssistantConfig | null {
    const data = get(musicAssistantData)
    if (!data.enabled || !data.url || !data.token || !data.playerId) return null
    return { url: data.url, token: data.token, playerId: data.playerId }
}

// Spotify is the default source. If Music Assistant is selected in the settings, Spotify is ignored (even if it is running)
async function requestState(): Promise<MediaState | null> {
    if (!get(musicAssistantData).enabled) return requestMain(Main.SPOTIFY_GET_STATE)

    const config = getMusicAssistantConfig()
    if (!config) return null
    return requestMain(Main.MUSIC_ASSISTANT_GET_STATE, config)
}

async function fetchState() {
    if (fetching) return
    fetching = true
    try {
        const res = await requestState()
        if (!res) {
            mediaState.set(null)
            lastFetched = lastArt = null
            return
        }

        mediaState.update((curr) => {
            let newState = res as MediaState
            if (curr && lastFetched && res.title === curr.title) {
                const diff = Math.abs(res.positionSec - curr.positionSec)
                if (Date.now() < lock) res.isPlaying = curr.isPlaying

                const isStale = res.isPlaying && lastFetched.isPlaying && res.positionSec === lastFetched.positionSec
                if ((isStale || diff < 1.5) && res.isPlaying === curr.isPlaying) {
                    newState = { ...curr, isPlaying: res.isPlaying, durationSec: res.durationSec, volume: res.volume }
                }
            }

            if (newState.bgColor)
                lastArt = newState.albumArt || null // color is already provided by the source
            else if (newState.albumArt && newState.albumArt !== lastArt) {
                lastArt = newState.albumArt
                extractColor(newState.albumArt)
            } else if (!newState.albumArt) newState.bgColor = "transparent"
            else if (curr) newState.bgColor = curr.bgColor

            return newState
        })
        lastFetched = res
    } catch (e) {
        console.error(e)
    } finally {
        fetching = false
    }
}

async function extractColor(url: string) {
    const img = new Image()
    img.crossOrigin = "Anonymous"
    img.src = url
    img.onload = () => {
        const canvas = document.createElement("canvas"),
            ctx = canvas.getContext("2d")
        if (!ctx) return
        canvas.width = canvas.height = 10
        ctx.drawImage(img, 0, 0, 10, 10)
        const data = ctx.getImageData(0, 0, 10, 10).data
        let best = { r: 0, g: 0, b: 0, score: -1 }

        for (let i = 0; i < data.length; i += 4) {
            const r = data[i],
                g = data[i + 1],
                b = data[i + 2]
            const { s, l } = rgbToHsl(r, g, b)
            let score = s * (1 - Math.abs(l - 0.5) * 2)
            if (l < 0.2 || l > 0.8) score *= 0.1
            if (score > best.score) best = { r, g, b, score }
        }

        const color = best.score < 0.1 ? (ctx.drawImage(img, 0, 0, 1, 1), ctx.getImageData(0, 0, 1, 1).data) : [best.r, best.g, best.b]
        mediaState.update((s) => (s ? { ...s, bgColor: `rgba(${color[0]}, ${color[1]}, ${color[2]}, 0.2)` } : s))
    }
}

function rgbToHsl(r: number, g: number, b: number) {
    r /= 255
    g /= 255
    b /= 255
    const max = Math.max(r, g, b),
        min = Math.min(r, g, b),
        l = (max + min) / 2
    let h = 0,
        s = 0
    if (max !== min) {
        const d = max - min
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
        if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
        else if (max === g) h = (b - r) / d + 2
        else h = (r - g) / d + 4
        h /= 6
    }
    return { h, s, l }
}

const runCmd = async (command: MediaCommand, value?: number) => {
    if (get(mediaState)?.source === "music_assistant") {
        const config = getMusicAssistantConfig()
        if (config) await requestMain(Main.MUSIC_ASSISTANT_COMMAND, { config, command, value })
        return
    }

    await requestMain(Main.SPOTIFY_COMMAND, { command, value })
}

export function playFavoriteById(id: string) {
    const favorite = get(musicAssistantData).favorites?.find((a) => a.id === id)
    if (favorite) return playFavorite(favorite.uri)
}

// start a Music Assistant playlist, album or track (uri) on the selected player
export async function playFavorite(uri: string) {
    const config = getMusicAssistantConfig()
    if (!config || !uri) return

    await requestMain(Main.MUSIC_ASSISTANT_PLAY, { config, uri })
    setTimeout(fetchState, 800)
}

export const togglePlay = async () => {
    mediaState.update((s) => (s ? ((lock = Date.now() + 2000), { ...s, isPlaying: !s.isPlaying }) : s))
    await runCmd("playpause")
}

export function mediaPlay() {
    if (get(mediaState)?.isPlaying) return
    mediaState.update((s) => (s ? ((lock = Date.now() + 2000), { ...s, isPlaying: true }) : s))
    return runCmd("playpause")
}
export function mediaPause() {
    if (!get(mediaState)?.isPlaying) return
    mediaState.update((s) => (s ? ((lock = Date.now() + 2000), { ...s, isPlaying: false }) : s))
    return runCmd("playpause")
}

const skip = async (command: MediaCommand) => {
    mediaState.update((s) => (s ? ((lock = Date.now() + 2000), { ...s, positionSec: 0, isPlaying: true }) : s))
    await runCmd(command)
    setTimeout(fetchState, 500)
}

export const skipNext = () => skip("next")
export const skipPrev = () => skip("prev")

export async function seekTo(pos: number) {
    mediaState.update((s) => (s ? { ...s, positionSec: pos } : s))
    await runCmd("seek", pos)
    setTimeout(fetchState, 300)
}

export async function fadePause() {
    if (get(mediaIsFading)) return
    mediaIsFading.set(true)

    let startVol = get(mediaState)?.volume || 1
    const fresh = await requestState()
    if (fresh) {
        if (!fresh.isPlaying) return mediaIsFading.set(false)
        startVol = fresh.volume
    }

    const duration_s = get(special).audio_fade_duration ?? 1.5
    const duration = Math.max(duration_s, 3) * 1000 // fade out time in ms (minimum 3 seconds)
    const stepMs = 50 // time between volume changes
    const steps = duration / stepMs
    for (let i = 1; i <= steps; i++) {
        await runCmd("setVolume", Math.max(0, startVol - (startVol / steps) * i))
        await wait(stepMs)
    }

    await runCmd("pause")
    await wait(500)
    await runCmd("setVolume", startVol)
    mediaIsFading.set(false)
}
