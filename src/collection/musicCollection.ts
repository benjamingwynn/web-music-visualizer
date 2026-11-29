import {writable, type Writable} from "svelte/store"
import {pQueue} from "../util/pQueue.ts"
import {lazy} from "../util/lazy.ts"
import {cache} from "../util/cache.ts"
import {identifyMusic} from "./identifyMusic.ts"
import {uint8ArrayToBase64, fileToBase64} from "../util/buffer.ts"
import {collectionLoadState} from "../app/state.ts"
import {tick} from "svelte"
import {b64Cache} from "../util/b64Cache.ts"

export type SongMetadata = {
	title: string
	albumName: string
	albumArtwork?: number
	albumArtist?: string
	year?: number
	track: number
	artist: string
}

export type Song = {
	id: string
	meta: Writable<SongMetadata>
	file: FileSystemFileHandle
}

export type MusicCollection = {
	albums: Writable<Record<string, Song[]>>
	songs: Song[]
	// artists: Record<string, MusicEntry[]>
	// albums: Record<string, MusicEntry[]>
}

const metaQueue = pQueue<SongMetadata>(10)
// const metaCache = new Map<string, SongMetadata>()

export async function clearAllMetadata() {
	;(await cache<SongMetadata>("b64:album-art")).clear()
	;(await cache<SongMetadata>("song-metadata")).clear()
	// location.reload()
}

async function getMetadataFor(metaCache: Map<string, SongMetadata>, path: string, f: FileSystemFileHandle, inherit?: Partial<SongMetadata>): Promise<SongMetadata> {
	console.log("query metadata for", path)
	collectionLoadState.set('Getting metadata for "' + path.split("/").at(-1) + '"...')
	// return from cache if available for path
	const cached = metaCache.get(path)
	if (cached) {
		console.log("cache hit for", path)
		return cached
	}
	const albumArt = await b64Cache("album-art")

	collectionLoadState.set('Extracting metadata for "' + path.split("/").at(-1) + '"...')
	console.time("metadata probe")

	let biggestImageNumber = inherit?.albumArtwork
	let biggestImage = biggestImageNumber != null ? albumArt.get(biggestImageNumber) : null
	const probed = await identifyMusic(await f.getFile())
	for (const picture of probed.common.picture ?? []) {
		const artUrl = `data:${picture.format};base64,${uint8ArrayToBase64(picture.data)}`
		if (!biggestImage || artUrl.length > biggestImage.length) {
			biggestImage = artUrl
			biggestImageNumber = albumArt.put(artUrl)
			console.log("using embedded artwork")
		}
	}
	let year = probed.common.originalyear ?? probed.common.year
	if (year !== undefined && year < 1850) year = undefined // ageist
	if (year !== undefined && year > 2500) year = undefined // planned obsolescence
	const rtn: SongMetadata = {
		...inherit,
		albumArtwork: biggestImageNumber,
		albumName: probed.common.album ?? "Unidentified Album",
		albumArtist: probed.common.albumartist ?? probed.common.artist ?? "Unidentified Artist",
		year,
		artist: probed.common.artist ?? "Unidentified Artist",
		title: probed.common.title ?? path,
		track: probed.common.track.no ?? 0,
		// track: probed.common.track.no ?? (probed.common.albumsort ? parseInt(probed.common.albumsort) : null) ?? 0,
	}
	// console.log("[probed]", probed)
	console.log("[track numbering!!]", rtn.albumName, rtn.title, "::", rtn.track)
	console.timeEnd("metadata probe")
	metaCache.set(path, rtn)

	// collectionLoadState.set(null) // unset since we're happening async and no more work is happening
	return rtn
}

const UNKNOWN_SONG: Omit<SongMetadata, "title"> = {albumName: "Unknown Album", artist: "Unknown Artist", track: 0}
export async function openMusicCollection(): Promise<MusicCollection> {
	const rootDir = await showDirectoryPicker({mode: "read", startIn: "music"})

	console.time("walk music collection")
	console.log(rootDir)

	const songs: Song[] = []
	const _albums = {} as Record<string, Song[]>
	const albums = writable(_albums)
	const albumInfo = new Map<string, {artist: string; name: string; year?: number}>()
	const trackInfo = new Map<Song, {track: number; title: string}>()
	const sortAlbums = () =>
		Object.fromEntries(
			Object.entries(_albums).sort(([a], [b]) => {
				const A = albumInfo.get(a)!
				const B = albumInfo.get(b)!
				return A.artist.localeCompare(B.artist) || (A.year ?? Infinity) - (B.year ?? Infinity) || A.name.localeCompare(B.name)
			})
		)

	let pending = 0
	let walkDone = false
	const settle = () => {
		if (walkDone && pending === 0) {
			console.warn("** all work done **")
			collectionLoadState.set(null)
		}
	}

	collectionLoadState.set("Loading cached library data...")
	await tick() // ^ let this always update
	const metaCache = await cache<SongMetadata>("song-metadata")
	const albumArt = await b64Cache("album-art")

	const walk = async (dirPath: string, dir: FileSystemDirectoryHandle) => {
		let albumArtwork: null | number = null

		collectionLoadState.set('Searching "' + dirPath + '" for music and cover art...')
		// look for sibling album art *first*
		for await (const [key, val] of dir.entries()) {
			if (val.kind === "file" && ["cover.jpg", "album.jpg", "folder.jpg", "front.jpg", "cover.png", "album.png", "folder.png", "front.png"].includes(key.toLowerCase())) {
				const path = dirPath + "/" + key
				console.warn("loading album art from", path)
				collectionLoadState.set('Loading cover art from "' + dirPath + '"...')
				const file = await val.getFile()
				const b64 = await fileToBase64(file)
				const mime = file.type || (key.endsWith(".png") ? "image/png" : "image/jpeg")
				const url = `data:${mime};base64,${b64}`
				albumArtwork = albumArt.put(url)
			}
		}

		const walking: Promise<void>[] = []

		for await (const [key, val] of dir.entries()) {
			const path = dirPath + "/" + key
			// console.log("*", key, val)
			if (val.kind === "directory") {
				// console.log("*open directory*", path)
				walking.push(walk(path, val))
			} else {
				// only include known file extensions
				const extension = key.split(".").at(-1)?.toLowerCase()
				if (!["mp3", "wav", "flac", "opus", "m4a", "ogg"].includes(extension ?? "")) {
					continue
				}
				const defaultSong: SongMetadata = {...UNKNOWN_SONG, title: key}
				if (albumArtwork != null) defaultSong.albumArtwork = albumArtwork

				pending++
				const metaPromise = metaQueue(() => getMetadataFor(metaCache, path, val, albumArtwork != null ? {albumArtwork} : undefined))
				metaPromise.catch(() => {
					pending--
					settle()
				})

				const song: Song = {
					id: key,
					file: val,
					meta: lazy(defaultSong, metaPromise, (m) => {
						collectionLoadState.set('Adding "' + m.title + '" to album...')

						const k = m.albumArtist + "::" + m.albumName
						_albums[k] = _albums[k] ?? []
						const info = albumInfo.get(k) ?? {artist: m.albumArtist ?? "", name: m.albumName}
						// album year is the earliest year of any of its tracks
						if (m.year != null && (info.year == null || m.year < info.year)) info.year = m.year
						albumInfo.set(k, info)
						// keep each album as a dense array ordered by track number (then title)
						trackInfo.set(song, {track: m.track, title: m.title})
						_albums[k].push(song)
						_albums[k].sort((a, b) => {
							const A = trackInfo.get(a)!
							const B = trackInfo.get(b)!
							return A.track - B.track || A.title.localeCompare(B.title)
						})
						albums.set(sortAlbums())
						console.log("add to album!", m.albumName, m.track)

						pending--
						settle()
					}),
				}
				collectionLoadState.set('Found song "' + key + '"')
				songs.push(song)
			}
		}

		await Promise.allSettled(walking)
	}

	await walk(".", rootDir)

	walkDone = true
	settle()

	const collection: MusicCollection = {
		albums,
		songs,
	}

	console.timeEnd("walk music collection")
	return collection
}
