import type {AudioTrackerContext} from "./tracker.ts"

export type VisualizationRender = (deltaTime: number, music: undefined | AudioTrackerContext) => void
export type VisualizationWork = (canvas: OffscreenCanvas, signal: AbortSignal) => VisualizationRender
export type VisualizationWorkReal = (canvas: null, signal: AbortSignal) => VisualizationRender

export type VisualizationInfo = {
	author: string
	name?: string
	description?: string
	gpu?: "webgpu" | "webgl"
	rating?: number
}

export type Visualization = {
	does: VisualizationWork
	info: VisualizationInfo
	url?: string
}
