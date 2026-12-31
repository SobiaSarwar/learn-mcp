// Claude and ChatGPT each publish a small page that says who they are (a Client
// ID Metadata Document). Our sign-in server reads that page when they connect.

// Only these two. The address comes from whoever is connecting, so without a
// fixed list a stranger could make our server open any address they like.
const ALLOWED_HOSTS = new Set(["claude.ai", "chatgpt.com"]);
const NOT_MODIFIED = 304;

export function isAllowedClientUrl(address: string): boolean {
	const url = URL.parse(address);
	return url?.protocol === "https:" && url.port === "" && ALLOWED_HOSTS.has(url.hostname);
}

export async function fetchClientMetadata(
	input: string | URL | Request,
	init?: RequestInit,
): Promise<Response> {
	const request = new Request(input, init);
	if (request.method !== "GET" || !isAllowedClientUrl(request.url)) {
		throw new TypeError("This app's address is not on our list");
	}
	const response = await fetch(request.url, {
		headers: request.headers,
		signal: init?.signal ?? null,
		// "manual" hands a redirect back to us instead of following it.
		redirect: "manual",
	});
	// A redirect could lead away from the allowed hosts. 304 is not a redirect: it
	// means "the copy you already have is still good".
	if (response.status >= 300 && response.status < 400 && response.status !== NOT_MODIFIED) {
		await response.body?.cancel();
		throw new TypeError("An app's identity page must not redirect");
	}
	return response;
}
