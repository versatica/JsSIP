// A small Chrome DevTools Protocol client. It starts the browser, finds the
// page and evaluates expressions in it.
//
// There are no dependencies. Node has `fetch` and `WebSocket`, and the
// protocol is JSON over a WebSocket, so this is all we need.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Path of the browser. `CHROME_PATH` wins, for a machine that keeps it
 * somewhere else.
 */
function browserPath() {
	const candidates = [
		process.env['CHROME_PATH'],
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		'/Applications/Chromium.app/Contents/MacOS/Chromium',
		'/usr/bin/google-chrome',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
	].filter(Boolean);

	const found = candidates.find(candidate => existsSync(candidate));

	if (!found) {
		throw new Error('no Chrome found: set CHROME_PATH to the browser to drive');
	}

	return found;
}

/** Call `attempt` until it returns a value, or fail. */
async function until(what, attempt, { tries = 100, every = 200 } = {}) {
	let last;

	for (let i = 0; i < tries; i++) {
		try {
			const value = await attempt();

			if (value) {
				return value;
			}
		} catch (error) {
			last = error;
		}

		await new Promise(resolve => setTimeout(resolve, every));
	}

	throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ''}`);
}

/**
 * Start a browser on the given page.
 *
 * @param url - Page to open.
 * @param headless - False to see the browser.
 */
export async function open(url, { headless = true } = {}) {
	const profile = await mkdtemp(path.join(tmpdir(), 'jssip-call-'));

	const browser = spawn(
		browserPath(),
		[
			...(headless ? ['--headless=new'] : []),
			// Port 0 means the browser picks a free one and writes it down. Two
			// runs at the same time do not collide.
			'--remote-debugging-port=0',
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--no-default-browser-check',
			// Same camera and microphone every run, granted without any click.
			'--use-fake-device-for-media-stream',
			'--use-fake-ui-for-media-stream',
			'--autoplay-policy=no-user-gesture-required',
			url,
		],
		{ stdio: 'ignore' }
	);

	const port = await until('the browser to listen', async () =>
		(await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'))
			.split('\n')[0]
			.trim()
	);

	const target = await until('the page to appear', async () => {
		const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();

		return targets.find(
			entry => entry.type === 'page' && entry.url.startsWith(url)
		);
	});

	const socket = new WebSocket(target.webSocketDebuggerUrl);

	await new Promise((resolve, reject) => {
		socket.addEventListener('open', resolve, { once: true });
		socket.addEventListener('error', reject, { once: true });
	});

	let lastId = 0;
	const pending = new Map();

	socket.addEventListener('message', event => {
		const message = JSON.parse(event.data);
		const waiting = pending.get(message.id);

		if (!waiting) {
			return;
		}

		pending.delete(message.id);

		if (message.error) {
			waiting.reject(new Error(JSON.stringify(message.error)));
		} else {
			waiting.resolve(message.result);
		}
	});

	function send(method, params) {
		return new Promise((resolve, reject) => {
			const id = ++lastId;

			pending.set(id, { resolve, reject });
			socket.send(JSON.stringify({ id, method, params }));
		});
	}

	/**
	 * Run the body of an async function in the page and return its value.
	 * The value must be valid JSON.
	 */
	async function evaluate(body) {
		const result = await send('Runtime.evaluate', {
			expression: `(async () => { ${body} })()`,
			awaitPromise: true,
			returnByValue: true,
		});

		if (result.exceptionDetails) {
			throw new Error(
				result.exceptionDetails.exception?.description ??
					JSON.stringify(result.exceptionDetails)
			);
		}

		return result.result.value;
	}

	return {
		evaluate,

		/** Wait until an expression in the page is true. */
		waitFor(what, expression) {
			return until(what, () => evaluate(`return Boolean(${expression});`));
		},

		/** Reload the page and wait until its script has run. */
		async reload() {
			await send('Page.navigate', { url });

			await until('the page to load', () =>
				evaluate(
					`return document.readyState === 'complete' &&
						typeof window.sessions === 'object';`
				)
			);
		},

		/** Stop the browser now. Used when the run is aborted. */
		kill() {
			socket.close();
			browser.kill();
		},

		async close() {
			socket.close();

			// `kill()` only sends the signal. A browser that is still closing
			// keeps writing to its profile, so we wait for it.
			const gone = new Promise(resolve => browser.once('exit', resolve));

			browser.kill();

			await Promise.race([
				gone,
				new Promise(resolve => setTimeout(resolve, 5000)),
			]);

			// The profile is a temporary directory. If it cannot be removed, say
			// nothing: the result of the run matters more.
			await rm(profile, {
				recursive: true,
				force: true,
				maxRetries: 10,
				retryDelay: 200,
			}).catch(() => undefined);
		},
	};
}
