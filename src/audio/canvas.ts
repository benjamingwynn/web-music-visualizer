import type {Analysis, DetectedBeat, DetectedSection, DetectedSegment, PositionEstimate} from "musiq"
import {createAudioTracker, type AudioTracker, type AudioTrackerContext} from "./tracker.ts"
export {type AudioTrackerContext}
import {writable} from "svelte/store"
import packageJson from "../../package.json" with {type: "json"}
import type {Visualization, VisualizationRender} from "./types.ts"
export type {DetectedBeat, DetectedSection, DetectedSegment, PositionEstimate}
//

export class MusicCanvas {
	public currentVisualizationId!: string
	public currentVisualizationIdStore = writable<string>()
	public currentVisualization?: Visualization
	private currentVisualizationRender?: VisualizationRender
	private audioTracker?: AudioTracker
	public static registeredVisualizations = new Map<string, Visualization>()
	public static registeredVisualizationsStore = writable<[string, Visualization][]>()
	private lastFrameTime: number = performance.now()
	private nextFrame?: number
	private audio?: HTMLAudioElement

	public error = writable<string | null>(null)
	private currentAbort?: AbortController

	constructor() {
		MusicCanvas.constructed.add(this)
	}

	public mountAudio(audio: HTMLAudioElement) {
		this.audio = audio

		// start first visualization
		this.startVisualization([...MusicCanvas.registeredVisualizations.keys()][0])
	}

	public stopTrackingAnalysis() {
		delete this.audioTracker
	}

	public async withAnalysis(analysis: Analysis) {
		this.audioTracker = createAudioTracker(analysis)
	}

	private onFrame = () => {
		const now = performance.now()
		const delta = now - this.lastFrameTime
		this.lastFrameTime = now
		// .

		if (this.currentVisualizationRender) {
			const music = this.audioTracker && this.audio && !this.audio.paused ? this.audioTracker(this.audio.currentTime) : undefined
			try {
				this.currentVisualizationRender(delta, music)
				this.error.set(null)
			} catch (err: any) {
				this.error.set(err.stack.toString())
				console.error("[draw error]", err)
			}
		}

		// queue new frame
		this.nextFrame = requestAnimationFrame(this.onFrame)
	}

	public startVisualization(id: string) {
		//
		const v = MusicCanvas.registeredVisualizations.get(id)
		if (!v) throw new Error("not found")
		if (this.currentAbort) {
			this.currentAbort.abort(new Error("The visualization is changing"))
		}
		this.currentVisualizationId = id
		this.currentVisualizationIdStore.set(id)
		this.currentVisualization = v
		try {
			const abort = new AbortController()
			// hacky to use null here, i think we'll need significant refactoring around all of this
			const drawFn = v.does(null, abort.signal)
			this.currentAbort = abort
			this.currentVisualizationRender = drawFn
			this.error.set(null)
		} catch (err) {
			console.error("[init error]", err)
			this.error.set(err.stack.toString())
			return
		}

		if (this.nextFrame) cancelAnimationFrame(this.nextFrame)
		this.nextFrame = requestAnimationFrame(this.onFrame)
		this.error.set(null)
	}

	public dispose() {
		if (this.nextFrame) cancelAnimationFrame(this.nextFrame)
		MusicCanvas.constructed.delete(this)
	}

	private static constructed = new Set<MusicCanvas>()

	public static registerVisualization(id: string, visualization: Visualization) {
		visualization.url = window._evalUrl
		MusicCanvas.registeredVisualizations.set(id, visualization)
		MusicCanvas.registeredVisualizationsStore.update(() => {
			const rtn = [...MusicCanvas.registeredVisualizations.entries()]
			return rtn
		})

		// restart the visualization if its re-registered
		for (const canvas of MusicCanvas.constructed) {
			if (canvas.currentVisualizationId === id) {
				canvas.startVisualization(id)
			}
		}
	}
}

// register the debug visualization
MusicCanvas.registerVisualization("debug", {
	info: {
		name: "Welcome Visualization",
		author: "Benjamin Gwynn",
		description: "Click on the name above to pick a different visualizer and change the visuals!",
	},
	does: () => {
		return () => {}
	},
})

// import("../visualizations/index.ts")
