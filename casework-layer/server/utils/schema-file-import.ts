import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { H3Event } from 'h3';
import { validateImportedFormSchema } from '~~/app/utils/form-schema';
import { MAX_SCHEMA_IMPORT_BYTES } from '#shared/schema-file-import';
import { formCreateError } from './form-create';
import { importXmlSchemaBytes } from './schema-import';
import { sanitizeImportFileName } from './schema-import/builder';
import { SchemaImportError, type SchemaFileImportResult } from './schema-import/types';

const JSON_CONTENT_TYPE_RE = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu;
const XML_CONTENT_TYPE_RE = /^(?:application|text)\/xml(?:\s*;\s*charset\s*=\s*(?:(?:"(?:utf-8|iso-8859-15|iso-8859-1|windows-1252)")|(?:utf-8|iso-8859-15|iso-8859-1|windows-1252)))?$/iu;

function malformed() {
    return formCreateError(400, 'errors.schema.importMalformed');
}

function tooLarge() {
    return formCreateError(413, 'errors.schema.importTooLarge');
}

function unsupportedMedia() {
    return formCreateError(415, 'errors.schema.importMedia');
}

function assertIdentityContentEncoding(event: H3Event) {
    const encoding = getHeader(event, 'content-encoding');
    if (encoding && encoding.trim().toLowerCase() !== 'identity') {
        throw unsupportedMedia();
    }
}

// Same bounded listener pattern as server/utils/geocoding-request.ts. Keep
// counting bytes for chunked requests and drain after exceeding the limit.
function readImportBytes(event: H3Event): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const webBody = event.web?.request?.body;
        if (event.web?.request && !webBody) {
            reject(malformed());
            return;
        }
        const request = webBody ? Readable.fromWeb(webBody as ReadableStream<Uint8Array>) : event.node.req;
        if (request.destroyed || request.readableEnded) {
            reject(malformed());
            return;
        }

        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;

        request.on('data', (chunk: Buffer) => {
            if (settled) return;
            size += chunk.length;
            if (size > MAX_SCHEMA_IMPORT_BYTES) {
                settled = true;
                chunks.length = 0;
                request.resume();
                reject(tooLarge());
                return;
            }
            chunks.push(chunk);
        });
        request.once('end', () => {
            if (settled) return;
            settled = true;
            resolve(Buffer.concat(chunks, size));
        });
        const fail = () => {
            if (settled) return;
            settled = true;
            reject(malformed());
        };
        request.once('aborted', fail);
        request.once('error', fail);
        request.once('close', fail);
    });
}

function readBoundedImportBytes(event: H3Event): Promise<Buffer> {
    const contentLength = getHeader(event, 'content-length');
    if (contentLength !== undefined) {
        if (!/^\d+$/u.test(contentLength)) throw malformed();
        if (Number(contentLength) > MAX_SCHEMA_IMPORT_BYTES) throw tooLarge();
    }

    return readImportBytes(event);
}

export async function readSchemaRequestJson(event: H3Event): Promise<unknown> {
    const contentType = getHeader(event, 'content-type') ?? '';
    if (!JSON_CONTENT_TYPE_RE.test(contentType.trim())) {
        throw unsupportedMedia();
    }
    assertIdentityContentEncoding(event);

    const bytes = await readBoundedImportBytes(event);
    try {
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
        throw malformed();
    }
}

export async function readSchemaFileImport(event: H3Event): Promise<SchemaFileImportResult> {
    const contentType = (getHeader(event, 'content-type') ?? '').trim();
    assertIdentityContentEncoding(event);

    if (JSON_CONTENT_TYPE_RE.test(contentType)) {
        const definition = await readSchemaRequestJson(event);
        const schema = validateImportedFormSchema(definition);
        if (!schema) throw formCreateError(422, 'errors.schema.importShape');

        return {
            title: schema.title,
            description: schema.description ?? '',
            // Keep the original definition, including valid classifications and metadata.
            definition: JSON.stringify(definition)
        };
    }

    if (XML_CONTENT_TYPE_RE.test(contentType)) {
        const bytes = await readBoundedImportBytes(event);
        const fileName = sanitizeImportFileName(getHeader(event, 'x-import-filename'));
        try {
            return importXmlSchemaBytes(bytes, { fileName });
        } catch (error: unknown) {
            if (error instanceof SchemaImportError) {
                throw formCreateError(error.statusCode, error.code);
            }
            throw error;
        }
    }

    throw unsupportedMedia();
}
