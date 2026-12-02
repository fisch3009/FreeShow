<script lang="ts">
    import { onMount } from "svelte"
    import { uid } from "uid"
    import type { ContentProviderId } from "../../../../electron/contentProviders/base/types"
    import { Main } from "../../../../types/IPC/Main"
    import { requestMain, sendMain } from "../../../IPC/main"
    import { activePage, activePopup, activeShow, activeTriggerFunction, cloudSyncData, connections, contentProviderData, disabledServers, maxConnections, musicAssistantData, notFound, obsData, outputs, popupData, ports, projectTemplates, providerConnections, saved, serverData, special } from "../../../stores"
    import { translateText } from "../../../utils/language"
    import { startRemoteController, stopRemoteController } from "../../../utils/remoteController"
    import { contentProviderSync } from "../../../utils/startup"
    import { keysToID, sortByName } from "../../helpers/array"
    import Icon from "../../helpers/Icon.svelte"
    import { checkWindowCapture } from "../../helpers/output"
    import T from "../../helpers/T.svelte"
    import InputRow from "../../input/InputRow.svelte"
    import Title from "../../input/Title.svelte"
    import MaterialButton from "../../inputs/MaterialButton.svelte"
    import MaterialDropdown from "../../inputs/MaterialDropdown.svelte"
    import MaterialNumberInput from "../../inputs/MaterialNumberInput.svelte"
    import MaterialTextInput from "../../inputs/MaterialTextInput.svelte"
    import MaterialToggleSwitch from "../../inputs/MaterialToggleSwitch.svelte"
    import Tip from "../../main/Tip.svelte"
    import { stopPcoPlanChangeWatcher } from "../../../utils/pcoPlanSync"

    let ip = "localhost"

    onMount(async () => {
        ip = ((await requestMain(Main.IP)) || ["localhost"])[0]
    })

    // WIP reset in popups
    // function reset() {
    //     ports.set({ remote: 5510, stage: 5511 })
    //     maxConnections.set(10)
    //     disabledServers.set({})
    //     serverData.set({ remote: { password: randomNumber(1000, 9999).toString() } })
    // }
    // const randomNumber = (from: number, to: number): number => Math.floor(Math.random() * (to - from)) + from

    function toggleServer(e: any, id: string) {
        let value = e.detail

        disabledServers.update((a) => {
            a[id] = !value
            return a
        })

        if (value) {
            popupData.set({ ip, id })
            activePopup.set("connect")
        }

        if (id === "output_stream") {
            if ($serverData?.output_stream?.outputId && !$outputs[$serverData.output_stream.outputId]) {
                serverData.update((a) => {
                    delete a.output_stream.outputId
                    return a
                })
            }

            if (value) checkWindowCapture()
        }
    }

    function toggleCompanion(e: any) {
        let value = e.detail

        serverData.update((a) => {
            if (!a.companion) a.companion = {}
            a.companion.enabled = value
            return a
        })
        sendMain(Main.SERVER_DATA, $serverData)

        if (value) sendMain(Main.WEBSOCKET_START, { port: $ports.companion, password: $serverData?.companion?.password })
        else sendMain(Main.WEBSOCKET_STOP)
    }

    function restart() {
        sendMain(Main.START, { ports: $ports, max: $maxConnections, disabled: $disabledServers, data: $serverData })
    }

    // restart servers on toggle on/off
    let initial = true
    $: {
        $disabledServers
        if (initial) initial = false
        else restart()
    }

    $: if ($activeTriggerFunction.includes("open_connection_") && ip !== "localhost") openConnection()
    function openConnection() {
        const id = $activeTriggerFunction.slice(16)
        popupData.set({ ip, id })
        activePopup.set("connect")
        activeTriggerFunction.set("")
    }

    const servers = [
        { id: "remote", name: "RemoteShow", icon: "connection", enabledByDefault: true },
        { id: "stage", name: "StageShow", icon: "stage", enabledByDefault: true },
        { id: "controller", name: "ControlShow", icon: "connection", enabledByDefault: false },
        // ...(($isOptimizedMode && $disabledServers.output_stream !== false) ? [] : [{ id: "output_stream", name: "OutputShow", icon: "stage", enabledByDefault: false }]),
        { id: "output_stream", name: "OutputShow", icon: "stage", enabledByDefault: false },
        // Bitfocus Companion (WebSocket/REST)
        { id: "companion", name: "API", icon: "companion", enabledByDefault: false, url: "https://freeshow.app/docs/companion" }
        // { id: "rest", name: "REST Listener", icon: "companion", enabledByDefault: false, url: "https://freeshow.app/docs/api" },
    ]
    // Camera
    // Answer / Guess / Poll

    $: cloudOnly = { churchApps: !!$special.churchAppsCloudOnly }
    function contentProviderConnect(providerId: ContentProviderId) {
        if (!$providerConnections[providerId] || cloudOnly[providerId]) {
            if (providerId === "churchApps") {
                special.update((a) => {
                    delete a.churchAppsCloudOnly
                    return a
                })

                if ($cloudSyncData.enabled === undefined) {
                    cloudSyncData.set({ enabled: false, id: "churchApps" })
                }
            }

            const data = providerId === "planningcenter" ? { syncFolderIds: $contentProviderData.planningcenter?.syncFolderIds || [], songOrigin: $contentProviderData.planningcenter?.songOrigin || "" } : undefined
            sendMain(Main.PROVIDER_LOAD_SERVICES, { providerId, cloudOnly: cloudOnly[providerId] || false, data })
        } else {
            if ($cloudSyncData.enabled && providerId === $cloudSyncData.id) {
                // should remain connected to cloud
                special.update((a) => {
                    a.churchAppsCloudOnly = true
                    return a
                })
                return
            }

            requestMain(Main.PROVIDER_DISCONNECT, { providerId }, (a) => {
                if (!a?.success) return
                providerConnections.update((c) => {
                    c[providerId] = false
                    return c
                })
                stopPcoPlanChangeWatcher()
            })
        }
    }

    function syncContentProvider() {
        contentProviderSync()

        activeShow.set(null)
        activePage.set("show")
        notFound.set({ show: [], bible: [] })
    }

    function updateProvider(id: ContentProviderId, key: string, value: any) {
        contentProviderData.update((a) => {
            if (!a[id]) a[id] = {}
            a[id][key] = value
            return a
        })

        saved.set(false)
    }

    $: projectTemplateOptions = [{ value: "", label: translateText("main.none") }, ...sortByName(keysToID($projectTemplates)).map(({ id, name }) => ({ value: id, label: name }))]

    $: providerOriginOptions = [
        { value: "", label: "Ask when existing show is found", data: "Ask to use online or local, if existing both places, first time" },
        { value: "local", label: "Prioritize local instance", data: "Use local if existing, download if not" },
        // currently for Planning Center only
        ...($providerConnections.planningcenter ? [{ value: "placeholder", label: "Always use local instance", data: "Creates placeholders for unmatched shows" }] : []),
        { value: "online", label: "Always use online instance", data: "Online instance will always be used" }
    ]

    // OnStage

    // OnStage team switching: instant for a team with cached tokens, one preselected browser
    // consent for a new team. The list comes from the connected user's confirmed teams.
    let onstageTeams: { id: string; name: string; current: boolean }[] = []
    let onstageTeamsRequested = false
    $: if ($providerConnections.onstage && !onstageTeamsRequested) {
        onstageTeamsRequested = true
        loadOnStageTeams()
    }
    $: if (!$providerConnections.onstage) {
        onstageTeamsRequested = false
        onstageTeams = []
    }
    async function loadOnStageTeams() {
        onstageTeams = (await requestMain(Main.ONSTAGE_GET_TEAMS)) || []
    }
    $: onstageTeamOptions = onstageTeams.map((team) => ({ value: team.id, label: team.name }))
    $: onstageCurrentTeamId = onstageTeams.find((team) => team.current)?.id || ""
    async function switchOnStageTeam(teamId: string) {
        if (!teamId || teamId === onstageCurrentTeamId) return
        const result = await requestMain(Main.ONSTAGE_SWITCH_TEAM, { teamId })
        if (result?.success) {
            syncContentProvider()
            loadOnStageTeams()
        }
    }

    // Remote Control

    function toggleRemoteController(value: boolean) {
        special.update((a) => ({ ...a, remoteController: value }))

        if (value) {
            popupData.set({ remoteController: true })
            activePopup.set("connect")
            if ($special.remoteControllerId) startRemoteController()
        } else {
            stopRemoteController()
        }
    }

    // OBS Controller

    let obsWasDisabled = !$obsData.enabled

    let obsIP = $obsData.ip || "localhost"
    let obsPort = $obsData.port || 4455
    $: if (obsIP || obsPort) obsData.update((d) => ({ ...d, ip: obsIP, port: obsPort }))

    // Music Assistant
    let maPlayers: { value: string; label: string }[] = []
    let maPlaylists: { value: string; label: string }[] = []
    let maError = false
    let maServers: { value: string; label: string }[] = []
    let maSearching = false
    let maLoggingIn = false
    let maLoginFailed = false

    $: maConfig = { url: $musicAssistantData.url || "", token: $musicAssistantData.token || "", playerId: $musicAssistantData.playerId || "" }

    async function loadMusicAssistant() {
        if (!maConfig.url || !maConfig.token) return

        const [players, playlists] = await Promise.all([requestMain(Main.MUSIC_ASSISTANT_PLAYERS, maConfig), requestMain(Main.MUSIC_ASSISTANT_PLAYLISTS, maConfig)])
        maError = !players
        maPlayers = (players || []).map((a) => ({ value: a.id, label: a.name + (a.available ? "" : " (offline)") }))
        maPlaylists = (playlists || []).map((a) => ({ value: a.uri, label: a.name }))
    }

    // Music Assistant servers announce themselves on the network
    async function findMusicAssistantServers() {
        maSearching = true
        const servers = await requestMain(Main.MUSIC_ASSISTANT_DISCOVER, undefined, undefined, 8000)
        maSearching = false

        maServers = (servers || []).map((a) => ({ value: a.url, label: `${a.name} (${a.url})` }))
        // no need to type anything if there is only one
        if (maServers.length === 1 && !$musicAssistantData.url) updateMusicAssistant("url", maServers[0].value)
    }

    // the user signs in on the Music Assistant login page in the browser, no token has to be copied
    async function signInMusicAssistant() {
        if (!maConfig.url || maLoggingIn) return

        maLoggingIn = true
        maLoginFailed = false
        const token = await requestMain(Main.MUSIC_ASSISTANT_LOGIN, { url: maConfig.url }, undefined, 200000)
        maLoggingIn = false

        if (!token) {
            maLoginFailed = true
            return
        }

        updateMusicAssistant("token", token)
        loadMusicAssistant()
    }

    function updateMusicAssistant(key: string, value: any) {
        musicAssistantData.update((a) => ({ ...a, [key]: value }))
    }

    function addFavorite(uri: string, name = "") {
        if (!uri) return
        name = name || maPlaylists.find((a) => a.value === uri)?.label || uri
        musicAssistantData.update((a) => ({ ...a, favorites: [...(a.favorites || []), { id: uid(), name, uri }] }))
    }

    function addEmptyFavorite() {
        musicAssistantData.update((a) => ({ ...a, favorites: [...(a.favorites || []), { id: uid(), name: "", uri: "" }] }))
    }

    function updateFavorite(id: string, key: "name" | "uri", value: string) {
        musicAssistantData.update((a) => ({ ...a, favorites: (a.favorites || []).map((f) => (f.id === id ? { ...f, [key]: value } : f)) }))
    }

    function removeFavorite(id: string) {
        musicAssistantData.update((a) => ({ ...a, favorites: (a.favorites || []).filter((f) => f.id !== id) }))
    }

    onMount(() => {
        if ($musicAssistantData.enabled) {
            loadMusicAssistant()
            findMusicAssistantServers()
        }
    })
</script>

{#each servers as server}
    {@const disabled = server.id === "companion" ? $serverData?.companion?.enabled !== true : server.enabledByDefault ? $disabledServers[server.id] === true : $disabledServers[server.id] !== false}
    {@const connections = Object.keys($connections[server.id.toUpperCase()] || {})?.length || 0}

    <InputRow>
        <MaterialButton
            style="flex: 1;justify-content: space-between;"
            {disabled}
            on:click={() => {
                popupData.set({ ip, id: server.id })
                activePopup.set("connect")
            }}
        >
            <span style="display: flex;align-items: center;justify-content: center;gap: 15px;">
                <Icon id={server.icon} size={1.1} />

                {server.name}

                {#if server.id === "companion"}
                    <span style="opacity: 0.5;font-size: 0.7em;margin-left: 5px;">WebSocket/REST/OSC/Companion</span>
                {/if}
                {#if connections}
                    <span style="opacity: 0.5;font-size: 0.7em;margin-left: 5px;">{connections}</span>
                {/if}
            </span>

            {#if server.id === "output_stream" && $serverData.output_stream?.sendAudio}
                <span style="border: none;display: flex;align-items: center;justify-content: end;">
                    <Icon id="volume" />
                </span>
            {/if}
        </MaterialButton>

        {#if server.id === "companion"}
            <MaterialToggleSwitch label="" checked={$serverData?.companion?.enabled === true} on:change={toggleCompanion} />
        {:else}
            <MaterialToggleSwitch label="" checked={server.enabledByDefault ? $disabledServers[server.id] !== true : $disabledServers[server.id] === false} on:change={(e) => toggleServer(e, server.id)} />
        {/if}
    </InputRow>
{/each}

<InputRow>
    <MaterialButton
        style="flex: 1;justify-content: space-between;"
        disabled={!$special.remoteController}
        on:click={() => {
            popupData.set({ remoteController: true })
            activePopup.set("connect")
        }}
    >
        <span style="display: flex;align-items: center;justify-content: center;gap: 15px;">
            <Icon id="web" size={1.1} />

            Remote Clicker
        </span>
    </MaterialButton>

    <MaterialToggleSwitch label="" checked={$special.remoteController} on:change={(e) => toggleRemoteController(e.detail)} />
</InputRow>

{#if !$providerConnections.planningcenter && (!$providerConnections.churchApps || cloudOnly.churchApps) && !$providerConnections.amazinglife && !$providerConnections.onstage}
    <!-- No provider connected - show connection options -->
    <Title label="settings.content_provider" icon="list" />

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("planningcenter")} style="flex: 1;" icon="login">
            <T id="settings.connect_to" replace={["Planning Center"]} />
        </MaterialButton>
    </InputRow>

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("churchApps")} style="flex: 1;" icon="login">
            <T id="settings.connect_to" replace={["ChurchApps"]} />
        </MaterialButton>
    </InputRow>

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("amazinglife")} style="flex: 1;" icon="login">
            <T id="settings.connect_to" replace={["APlay"]} />
        </MaterialButton>
    </InputRow>

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("onstage")} style="flex: 1;" icon="login">
            <T id="settings.connect_to" replace={["OnStage"]} />
        </MaterialButton>
    </InputRow>
{:else if $providerConnections.planningcenter}
    <!-- Planning Center connected -->
    <Title label="Content Provider: Planning Center" icon="list" />

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("planningcenter")} style="flex: 1;border-bottom: 2px solid var(--connected) !important;" icon="logout">
            <T id="settings.disconnect_from" replace={["Planning Center"]} />
        </MaterialButton>
        <MaterialButton icon="cloud_sync" on:click={syncContentProvider}>
            <T id="cloud.sync" />
        </MaterialButton>
        <MaterialButton on:click={() => sendMain(Main.URL, "https://planningcenter.com")} title="Planning Center" white>
            <Icon id="launch" white />
        </MaterialButton>
    </InputRow>

    <MaterialToggleSwitch label="settings.auto_sync_startup" checked={$contentProviderData.planningcenter?.autoSync !== false} on:change={(e) => updateProvider("planningcenter", "autoSync", e.detail)} />

    {#if $contentProviderData.planningcenter?.autoSync !== false}
        <InputRow>
            <!-- <MaterialPopupButton label="popup.sync_folders" value="" name="" icon="folder" popupId="sync_folders" on:click={() => activePopup.set("sync_folders")} style="flex: 1;" /> -->
            <MaterialButton icon="folder" on:click={() => activePopup.set("sync_folders")} style="flex: 1;">
                <T id="popup.sync_folders" />
            </MaterialButton>
        </InputRow>
    {/if}

    <MaterialDropdown label="Song origin" options={providerOriginOptions} value={$contentProviderData.planningcenter?.songOrigin || ""} on:change={(e) => updateProvider("planningcenter", "songOrigin", e.detail)} />
    {#if Object.keys($projectTemplates).length}
        <MaterialDropdown label="actions.project_template" options={projectTemplateOptions} value={$contentProviderData.planningcenter?.projectTemplate || ""} on:change={(e) => updateProvider("planningcenter", "projectTemplate", e.detail)} />
    {/if}
{:else if $providerConnections.churchApps && !cloudOnly.churchApps}
    <!-- ChurchApps connected -->
    <Title label="Content Provider: ChurchApps" icon="list" />

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("churchApps")} style="flex: 1;border-bottom: 2px solid var(--connected) !important;" icon="logout">
            <T id="settings.disconnect_from" replace={["ChurchApps"]} />
        </MaterialButton>
        <MaterialButton icon="cloud_sync" on:click={syncContentProvider}>
            <T id="cloud.sync" />
        </MaterialButton>
        <MaterialButton title="<b>popup.sync_categories:</b> settings.sync_categories_tip" icon="options" on:click={() => activePopup.set("sync_categories")} />
        <MaterialButton on:click={() => sendMain(Main.URL, "https://b1.church")} title="B1.Church" white>
            <Icon id="launch" white />
        </MaterialButton>
    </InputRow>

    <MaterialDropdown label="Song origin" options={providerOriginOptions} value={$contentProviderData.churchApps?.songOrigin || ""} on:change={(e) => updateProvider("churchApps", "songOrigin", e.detail)} />

    {#if $cloudSyncData.enabled}
        <Tip type="warning" value="This is unrelated to the Cloud sync found in 'Files'. This is for the content manager / curriculum." top={20} />
    {/if}
{:else if $providerConnections.amazinglife}
    <!-- APlay connected -->
    <Title label="Content Provider: APlay" icon="list" />

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("amazinglife")} style="flex: 1;border-bottom: 2px solid var(--connected) !important;" icon="logout">
            <T id="settings.disconnect_from" replace={["APlay"]} />
        </MaterialButton>
        <!-- Nothing to sync yet -->
        <!-- <MaterialButton icon="cloud_sync" on:click={syncContentProvider}>
            <T id="cloud.sync" />
        </MaterialButton> -->
    </InputRow>
{:else if $providerConnections.onstage}
    <!-- OnStage connected -->
    <Title label="Content Provider: OnStage" icon="list" />

    <InputRow>
        <MaterialButton on:click={() => contentProviderConnect("onstage")} style="flex: 1;border-bottom: 2px solid var(--connected) !important;" icon="logout">
            <T id="settings.disconnect_from" replace={["OnStage"]} />
        </MaterialButton>
        <MaterialButton icon="cloud_sync" on:click={syncContentProvider}>
            <T id="cloud.sync" />
        </MaterialButton>
        <MaterialButton on:click={() => sendMain(Main.URL, "https://getonstage.app")} title="OnStage" white>
            <Icon id="launch" white />
        </MaterialButton>
    </InputRow>

    <MaterialToggleSwitch label="settings.auto_sync_startup" checked={$contentProviderData.onstage?.autoSync !== false} on:change={(e) => updateProvider("onstage", "autoSync", e.detail)} />

    {#if onstageTeams.length > 1}
        <MaterialDropdown label="Team" options={onstageTeamOptions} value={onstageCurrentTeamId} on:change={(e) => switchOnStageTeam(e.detail)} />
    {/if}

    <MaterialDropdown label="Song origin" options={providerOriginOptions} value={$contentProviderData.onstage?.songOrigin || ""} on:change={(e) => updateProvider("onstage", "songOrigin", e.detail)} />
{/if}

<!-- OBS Studio Controller -->
<Title label="OBS Studio" icon="record" />

<InputRow arrow={$obsData.enabled}>
    <MaterialToggleSwitch
        label="OBS Studio Controller"
        style="width: 100%;"
        checked={$obsData.enabled}
        defaultValue={false}
        on:change={(e) => {
            if (!e.detail) obsWasDisabled = true
            obsData.update((a) => ({ ...a, enabled: e.detail }))
        }}
    />

    <div slot="menu">
        <MaterialTextInput label="IP" value={obsIP} defaultValue="localhost" placeholder="localhost" on:change={(e) => (obsIP = e.detail)} />
        <MaterialNumberInput label="settings.port" value={obsPort} defaultValue={4455} placeholder="4455" on:change={(e) => (obsPort = e.detail)} />
    </div>
</InputRow>

{#if $obsData.enabled && obsWasDisabled}
    <Tip value="edit.position: guide_title.drawer > tabs.functions > OBS Studio" top={15} />
{/if}

<!-- Music Assistant -->
<Title label="Music Assistant" icon="music" />

<MaterialDropdown
    label="Music panel source"
    value={$musicAssistantData.enabled ? "music_assistant" : "spotify"}
    options={[
        { value: "spotify", label: "Spotify" },
        { value: "music_assistant", label: "Music Assistant" }
    ]}
    on:change={(e) => {
        updateMusicAssistant("enabled", e.detail === "music_assistant")
        if (e.detail === "music_assistant") {
            loadMusicAssistant()
            findMusicAssistantServers()
        }
    }}
/>

{#if $musicAssistantData.enabled}
    <div class="musicAssistant">
        {#if maServers.length}
            <MaterialDropdown label="Server found on the network" value={maServers.find((a) => a.value === maConfig.url)?.value || ""} options={maServers} on:change={(e) => updateMusicAssistant("url", e.detail)} />
        {/if}
        <MaterialButton on:click={findMusicAssistantServers} icon="refresh" disabled={maSearching}>{maSearching ? "Searching..." : "Search for servers"}</MaterialButton>
        <MaterialTextInput label="URL" value={$musicAssistantData.url || ""} placeholder="http://192.168.1.10:8095" on:change={(e) => updateMusicAssistant("url", e.detail)} />
        <MaterialButton on:click={signInMusicAssistant} icon="login" disabled={!maConfig.url || maLoggingIn}>{maLoggingIn ? "Waiting for sign in in the browser..." : "Sign in with browser"}</MaterialButton>
        {#if maLoginFailed}
            <p style="padding: 0 10px; color: var(--secondary);">Sign in failed or timed out</p>
        {/if}
        <MaterialTextInput label="Access token (set by the sign in, or paste one)" type="password" value={$musicAssistantData.token || ""} on:change={(e) => updateMusicAssistant("token", e.detail)} />
        <MaterialButton on:click={loadMusicAssistant} icon="refresh" disabled={!maConfig.url || !maConfig.token}>Load players</MaterialButton>
        {#if maError}
            <p style="padding: 0 10px; color: var(--secondary);">Could not connect to Music Assistant</p>
        {/if}

        <MaterialDropdown label="Player" value={maConfig.playerId} options={maPlayers.length ? maPlayers : maConfig.playerId ? [{ value: maConfig.playerId, label: maConfig.playerId }] : []} on:change={(e) => updateMusicAssistant("playerId", e.detail)} />

        {#each $musicAssistantData.favorites || [] as favorite}
            <InputRow>
                <MaterialTextInput label="media.favourite" value={favorite.name} on:change={(e) => updateFavorite(favorite.id, "name", e.detail)} />
                <MaterialTextInput label="URI" value={favorite.uri} on:change={(e) => updateFavorite(favorite.id, "uri", e.detail)} />
                <MaterialButton icon="delete" title="actions.remove" on:click={() => removeFavorite(favorite.id)} />
            </InputRow>
        {/each}

        {#if maPlaylists.length}
            <MaterialDropdown label="Add favorite playlist" value="" options={maPlaylists} on:change={(e) => addFavorite(e.detail)} />
        {/if}
        <MaterialButton icon="add" on:click={addEmptyFavorite}>Add favorite (URI)</MaterialButton>
    </div>
{/if}
