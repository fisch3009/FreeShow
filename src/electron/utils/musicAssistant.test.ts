import http from "http"
import type { AddressInfo } from "net"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { loginMusicAssistant, serverFromService } from "./musicAssistant"

describe("serverFromService", () => {
    it("uses the base_url announced by the server", () => {
        const server = serverFromService({ host: "mass.local", port: 8095, addresses: ["192.168.1.5"], txt: { base_url: "http://192.168.1.5:8095", name: "Music Assistant", server_version: "2.10.13" } })
        expect(server).toEqual({ name: "Music Assistant", url: "http://192.168.1.5:8095", version: "2.10.13" })
    })

    it("falls back to the IPv4 address and port", () => {
        const server = serverFromService({ host: "mass.local", port: 8095, addresses: ["fe80::1", "10.0.0.5"], txt: {} })
        expect(server).toEqual({ name: "mass.local", url: "http://10.0.0.5:8095", version: undefined })
    })

    it("ignores services without an address", () => {
        expect(serverFromService({ host: "mass.local", port: 8095, addresses: ["fe80::1"], txt: {} })).toBeNull()
    })
})

describe("loginMusicAssistant", () => {
    let fakeServer: http.Server
    let baseUrl: string
    let tokenCreateStatus = 200

    beforeEach(async () => {
        tokenCreateStatus = 200
        // minimal fake Music Assistant API: only "auth/token/create" for a valid login token
        fakeServer = http.createServer((req, res) => {
            let body = ""
            req.on("data", (chunk) => (body += chunk))
            req.on("end", () => {
                const command = JSON.parse(body || "{}").command
                if (req.url === "/api" && command === "auth/token/create" && req.headers.authorization === "Bearer login-token") {
                    res.writeHead(tokenCreateStatus, { "Content-Type": "application/json" })
                    res.end(tokenCreateStatus === 200 ? JSON.stringify("long-lived-token") : "")
                    return
                }
                res.writeHead(401).end()
            })
        })
        await new Promise<void>((resolve) => fakeServer.listen(0, "127.0.0.1", resolve))
        baseUrl = `http://127.0.0.1:${(fakeServer.address() as AddressInfo).port}`
    })

    afterEach(() => {
        fakeServer.close()
        fakeServer.closeAllConnections()
    })

    // the browser: opens the login url, and after signing in the server redirects to the return_url with the code
    function browser(code: string | null, state?: string) {
        return (loginUrl: string) => {
            const url = new URL(loginUrl)
            expect(url.origin + url.pathname).toBe(baseUrl + "/login")
            expect(url.searchParams.get("device_name")).toBe("FreeShow")

            const returnUrl = new URL(url.searchParams.get("return_url") as string)
            expect(returnUrl.hostname).toBe("127.0.0.1")
            if (state) returnUrl.searchParams.set("state", state)
            if (code) returnUrl.searchParams.set("code", code)
            fetch(returnUrl.toString()).catch(() => {})
        }
    }

    it("returns a long-lived token after signing in", async () => {
        const token = await loginMusicAssistant(baseUrl, browser("login-token"), 5000)
        expect(token).toBe("long-lived-token")
    })

    it("keeps the login token if no long-lived token can be created", async () => {
        tokenCreateStatus = 500
        const token = await loginMusicAssistant(baseUrl, browser("login-token"), 5000)
        expect(token).toBe("login-token")
    })

    it("ignores callbacks with a wrong state", async () => {
        const token = await loginMusicAssistant(baseUrl, browser("login-token", "wrong"), 500)
        expect(token).toBeNull()
    })

    it("gives up without a code or after the timeout", async () => {
        expect(await loginMusicAssistant(baseUrl, browser(null), 5000)).toBeNull()
        expect(await loginMusicAssistant(baseUrl, () => {}, 300)).toBeNull()
    })

    it("does nothing without an address", async () => {
        expect(await loginMusicAssistant("", () => {})).toBeNull()
    })
})
