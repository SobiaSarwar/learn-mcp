// Small helpers for our sign-in pages. They are plain HTML with no JavaScript.

// Names and addresses come from strangers, so nothing goes into a page as it is.
function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

// HTML that is already safe. Anything else put into html`...` gets escaped.
export class SafeHtml {
	readonly value: string;
	constructor(value: string) {
		this.value = value;
	}
}

type Part = string | SafeHtml | Array<SafeHtml>;

function render(part: Part): string {
	if (typeof part === "string") {
		return escapeHtml(part);
	}
	return Array.isArray(part) ? part.map((item) => item.value).join("") : part.value;
}

export function html(strings: TemplateStringsArray, ...parts: Array<Part>): SafeHtml {
	return new SafeHtml(
		strings.reduce((text, piece, index) => text + render(parts[index - 1] ?? "") + piece),
	);
}

// For names that strangers choose. Hidden characters can turn the text around them
// backwards or start a new line, so that a page or a list seems to say something
// else. This takes them out and keeps the name short.
export function cleanName(name: string): string {
	return name
		.replaceAll(/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]+/gu, " ")
		.replaceAll(/\s+/g, " ")
		.trim()
		.slice(0, 100);
}

const STYLE = `
	:root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.5; }
	main { max-width: 26rem; margin: 3rem auto; padding: 0 1rem; }
	label { display: block; margin: 1rem 0; }
	input { box-sizing: border-box; width: 100%; padding: 0.6rem; font: inherit; }
	button { width: 100%; padding: 0.7rem; margin: 0.3rem 0; font: inherit; cursor: pointer; }
	.problem { border-left: 4px solid #c0392b; padding-left: 0.8rem; }
`;

export function page(title: string, body: SafeHtml, status = 200, headers = new Headers()) {
	const nonce = crypto.randomUUID();
	const document = html`<!doctype html>
		<html lang="en">
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<title>${title}</title>
				<style nonce="${nonce}">${new SafeHtml(STYLE)}</style>
			</head>
			<body>
				<main>
					<h1>${title}</h1>
					${body}
				</main>
			</body>
		</html>`;
	headers.set("Content-Type", "text/html; charset=utf-8");
	headers.set("Cache-Control", "no-store");
	// The address holds the sign-in request, so other sites never get to see it.
	headers.set("Referrer-Policy", "same-origin");
	headers.set("X-Content-Type-Options", "nosniff");
	// From now on, the browser uses only the encrypted address of this server.
	headers.set("Strict-Transport-Security", "max-age=31536000");
	// Nothing may run here and no site may put this page in a frame. form-action
	// lets a form end at the app the person came from, which browsers check too.
	headers.set(
		"Content-Security-Policy",
		`default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' https: http://localhost:* http://127.0.0.1:*`,
	);
	return new Response(document.value, { status, headers });
}
