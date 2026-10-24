export async function sha256(input: ArrayBuffer): Promise<string> {
	const t = performance.now()
	const hash = await crypto.subtle.digest("SHA-256", input)

	const rtn = Array.from(new Uint8Array(hash))
		.map((b) => b.toString(16).padStart(2, "0"))
		.join("")
	console.log("sha256 finished in", performance.now() - t)
	return rtn
}
