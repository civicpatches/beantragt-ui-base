import { Readable } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { H3Event } from 'h3';

/**
 * Reads a request body with a hard byte bound, including chunked requests
 * without Content-Length. `tooLarge` receives the bytes read and must throw
 * the caller's 413 error. Node connections are closed after the response.
 */
export async function readBoundedBody(event: H3Event, maxBytes: number, tooLarge: (size: number) => never): Promise<string | undefined> {
    return (await readBoundedBodyBytes(event, maxBytes, tooLarge))?.toString('utf8');
}

export function readBoundedBodyBytes(event: H3Event, maxBytes: number, tooLarge: (size: number) => never): Promise<Buffer | undefined> {
    const webBody = event.web?.request?.body;
    if (webBody === null) return Promise.resolve(undefined);
    const request = webBody ? Readable.fromWeb(webBody as NodeReadableStream<Uint8Array>) : event.node.req;
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const cleanup = () => {
            request.off('data', onData);
            request.off('end', onEnd);
            request.off('error', onError);
            request.off('aborted', onAborted);
        };
        const onError = (error: Error) => {
            cleanup();
            reject(error);
        };
        const onAborted = () => onError(new Error('Request aborted'));
        const onEnd = () => {
            cleanup();
            resolve(size ? Buffer.concat(chunks, size) : undefined);
        };
        const onData = (chunk: Buffer | string) => {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > maxBytes) {
                cleanup();
                if (webBody) {
                    request.destroy();
                } else {
                    request.pause();
                    event.node.res.setHeader('Connection', 'close');
                    event.node.res.once('finish', () => request.destroy());
                }
                try {
                    tooLarge(size);
                } catch (error) {
                    reject(error);
                }
                return;
            }
            chunks.push(bytes);
        };
        request.on('data', onData);
        request.once('end', onEnd);
        request.once('error', onError);
        request.once('aborted', onAborted);
    });
}
