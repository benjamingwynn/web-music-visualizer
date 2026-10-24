<script lang="ts">
	import {onMount, getContext} from "svelte"
	import type {Writable} from "svelte/store"
	import tsBlankSpace from "ts-blank-space"
	import Window from "./Window.svelte"
	import Monaco from "./Monaco.svelte"
	import {MusicCanvas as _MusicCanvas} from "api"
	import {acceptedSecurityWarning} from "../app/state.ts"
	import {MusicCanvas} from "../audio/canvas.ts"
	import type {Visualization, VisualizationWork} from "../audio/types.ts"

	const showVisualizationUrl = getContext<Writable<string[] | undefined>>("showVisualizationUrl")

	let evalOnChange = true
	let immediatelyEval = true

	export let code: string
	export let title: string
	export let onChange = (code: string) => {}
	export let hidden = false
	export let url: string

	let resolveReady: () => void
	let ready = new Promise<void>((resolve) => {
		resolveReady = resolve
	})

	let monacoEditor: Monaco | undefined

	$: hidden, requestAnimationFrame(() => monacoEditor?.layout())

	let error: string | undefined = undefined

	export const setCode = (code: string) => {
		monacoEditor?.setValue(code)
	}
	let block = false

	async function doEval(runtimeCode: string) {
		if (block) return
		block = true
		// lazy filter to not include import in eval, so we can copy/paste between real source easier
		runtimeCode = runtimeCode
			.split("\n")
			.filter((ln) => (ln.trim().startsWith("import ") ? false : true))
			.join("\n")

		console.log("will evaluate", {runtimeCode})
		try {
			console.log("wait for ready...")
			await ready // have to wait until we're ready
			// eval in worker/iframe
			console.log("now ready so can eval, evaling...")
			send({eval: runtimeCode})
			error = undefined
			console.log("... runtime okay!")
		} catch (err: any) {
			console.log("... runtime error!")
			// $showVisualizationUrl = [...$showVisualizationUrl, window._evalUrl]
			console.error(err)
			window._error = err
			error = _error.toString()
		}
		block = false
	}

	function run(newCode: string) {
		localStorage.codeBackup = newCode

		// localStorage._editorValue = code
		console.log("compiling...")
		const runtimeCode = tsBlankSpace(newCode)
		console.log("... compile okay!")

		if (evalOnChange) {
			doEval(runtimeCode)
		}
	}

	onMount(() => {
		if (immediatelyEval) {
			run(code)
		}
	})

	const worker = `
		console.log("Hello World from worker!")

		let viz,a
		const MusicCanvas = {
			registerVisualization: (k, v) => {
				viz = v
				self.postMessage({meta: {id: k, info: v.info}})
			}
		}

		let canvas,ctx,frame
		onmessage = (e) => {
			// (canvas available after ready)
			if (e.data.eval) {
				console.log("eval in worker")
				try {
					eval(e.data.eval)
				} catch (err) {
					console.error('eval error', err)
				}
				console.log("finish eval in worker")

				if (viz) {
					if(a)a.abort('visual is changing')
					a=new AbortController()
				}
				return
			}

			if (e.data === 'start') {
				frame = viz.does(canvas,a)
				return
			}
			if (e.data === 'abort') {
				console.warn('aborting in worker')
				if(a)a.abort('visual is changing')
				return
			}
			if (e.data.canvas) {
				canvas = e.data.canvas
				self.postMessage('ready')
				return
			}
			if (e.data.dt) {
				if (canvas && frame) frame(e.data.dt, e.data.music)
				self.postMessage('done')
				return
			}

			console.log(e.data)
		}

		setInterval(() => self.postMessage('alive'), 1000)
	`
	const iframeScript = document.createElement("script")
	iframeScript.textContent = `
		const code = \`${worker}\`

		console.warn('iframe support', {
			secureContext: self.isSecureContext,
			hasWebGPU: !!navigator.gpu,
		})
		const blob = new Blob([code], {
			type: "text/javascript"
		})

		const url = URL.createObjectURL(blob)
		let worker = new Worker(new URL(url))

		let htmlCanvas
		const init = (w,h) => {
			if (htmlCanvas) {
				worker.postMessage('abort')
				htmlCanvas.remove()
			}
			htmlCanvas = document.createElement("canvas")
			htmlCanvas.width=w
			htmlCanvas.height=h
			console.log('setup htmlCanvas set its width and height',w,h)
			const offscreen = htmlCanvas.transferControlToOffscreen()
			document.body.append(htmlCanvas)
			worker.postMessage({ canvas: offscreen }, [offscreen])
		}

		init(${window.innerWidth}, ${window.innerHeight})

		let next,music,lastT=performance.now()
		const startRaf = () => next = requestAnimationFrame(frame)
		const stopRaf = () => cancelAnimationFrame(next)
		const frame = () => {
			const dt = performance.now() - lastT
			worker.postMessage({ dt, music })
			next = requestAnimationFrame(frame)
		}
		worker.onmessage = (event) => {
			if (event.data === 'done') {
				lastT = performance.now()
				return
			}
			window.parent.postMessage(event.data, '*')
		}

		window.addEventListener("message", (event) => {
			if (event.data.resize) {
				console.log('see resize', event.data.resize)
				init(event.data.resize.w, event.data.resize.h)
				return
			}
			if (event.data === 'start') {
				startRaf() // intentional no return
			}
			if (event.data === 'abort') {
				stopRaf()
				worker.postMessage('abort')
				return
			}
			if (event.data.music) {
				music=event.data.music
				return
			}
			console.log("iframe->worker", event)
			worker.postMessage(event.data)
		});
	`

	const iframeSrc = `<body style="margin:0;background:black">${iframeScript.outerHTML}</body>`
	const iframeBlob = new Blob([iframeSrc], {type: "text/html"})
	const iframeUrl = URL.createObjectURL(iframeBlob)

	let lastAlive
	let iframe: HTMLIFrameElement
	function send(data: any) {
		if (!iframe.contentWindow) throw new Error("Expected iFrame to have spawned window")
		iframe.contentWindow.postMessage(data, "*")
	}

	let active = false

	// this is what registers into the real MusicCanvas
	// (hack for right now - we'll need to separate the public registerVisualization from this private/internal one)
	const does: VisualizationWork = (nullCanvas: HTMLCanvasElement, abort: AbortSignal) => {
		abort.addEventListener("abort", () => {
			active = false
			send("abort")
		})
		active = true
		send("start")
		return (deltaTime, music) => {
			if (music) send({music})
		}
	}
</script>

<svelte:window
	on:resize={() => {
		if (active) {
			send({resize: {w: window.innerWidth, h: window.innerHeight}})
		}
	}}
	on:message={(event) => {
		if (event.source === iframe.contentWindow) {
			if (event.data === "ready") {
				resolveReady()
				return
			}
			if (event.data === "alive") {
				lastAlive = performance.now()
				return
			}
			if (event.data.meta) {
				console.log("register", event.data.meta.id, event.data.meta.info)

				window._evalUrl = url
				// ^ this is a hack so that when we're eval-ing the file, we know where it came from,
				// and so MusicCanvas::registerVisualization can say what URL made the visual even
				// though we're technically in an eval, so stack wouldn't work

				MusicCanvas.registerVisualization(event.data.meta.id, {does, info: event.data.meta.info})

				return
			}
			console.log("got unknown message from our iframe", event)
		}
	}}
/>

<iframe hidden={!active} bind:this={iframe} src={iframeUrl} sandbox="allow-scripts" allow="webgpu"></iframe>

<Window
	onClose={() => {
		$showVisualizationUrl = $showVisualizationUrl.filter((x) => x !== url)
	}}
	{hidden}
	{title}
	onResize={() => {
		console.log("resized window!")
		requestAnimationFrame(() => {
			monacoEditor?.layout()
		})
	}}
>
	<div class="outer">
		{#if error}
			<div class="error">{error}</div>
		{/if}

		{#if !$acceptedSecurityWarning}
			<div class="warning">
				<h1>Security warning</h1>
				<p>Editing visualisations, while cool, poses a massive security risk in its current form. This eval's on the main thread, meaning it can effectively be able to do anything on this page. <strong>You've been warned.</strong> This is for cool factor, not an exercise in best practice security.</p>
				<button
					type="button"
					on:click={() => {
						$acceptedSecurityWarning = true
					}}>I know what I'm doing, let me edit code</button
				>
			</div>
		{:else}
			<div class="editor">
				<Monaco
					bind:this={monacoEditor}
					{code}
					onChange={(newCode) => {
						onChange(newCode)
						run(newCode)
					}}
				/>
			</div>

			<div class="controls">
				<button
					type="button"
					on:click={() => {
						run(monacoEditor.getValue())
					}}>execute code</button
				>
				<label><input type="checkbox" bind:checked={evalOnChange} /> automatically execute on code change</label>
			</div>
		{/if}
	</div>
</Window>

<style>
	.error {
		color: pink;
		background: darkred;
		border: solid thin red;
	}

	.warning {
		height: 100%;
	}

	.outer {
		--controls-height: 4em;
		height: 100%;
	}

	.editor {
		height: calc(100% - var(--controls-height));
	}

	.controls {
		height: var(--controls-height);
	}

	iframe {
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		height: 100%;
		z-index: -1;
		border: 0;
	}
</style>
