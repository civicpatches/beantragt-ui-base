import { SaxesParser } from 'saxes';
import { MAX_SCHEMA_IMPORT_BYTES, type SchemaImportNotice } from '#shared/schema-file-import';
import { SchemaImportError, type ParsedXmlDocument, type XmlNode } from './types';

export const MAX_XML_DEPTH = 64;
export const MAX_XML_ELEMENTS = 20_000;
export const MAX_XML_ATTRIBUTES_PER_ELEMENT = 128;
export const MAX_XML_ATTRIBUTE_VALUE_CHARS = 16_384;
export const MAX_XML_NODE_TEXT_CHARS = 256 * 1024;

const XML_DECL_ENCODING_PATTERN = /^<\?xml\s+[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/iu;
const XML_DECL_VERSION_PATTERN = /^<\?xml\s+[^>]*version\s*=\s*["']([^"']+)["']/iu;
const FORBIDDEN_DTD_OR_ENTITY_PATTERN = /<!\s*(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)\b/iu;
// eslint-disable-next-line no-control-regex
const FORBIDDEN_DECODED_CONTROL_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u;
const STRIPPED_SUBTREE_LOCAL_NAMES = new Set(['bgrpicturecode', 'picturecode', 'odbcacc', 'editpassword']);
const UNSAFE_ATTRIBUTE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const LATIN9_OVERRIDES: Record<number, string> = {
    0xA4: '\u20AC', // €
    0xA6: '\u0160', // Š
    0xA8: '\u0161', // š
    0xB4: '\u017D', // Ž
    0xB8: '\u017E', // ž
    0xBC: '\u0152', // Œ
    0xBD: '\u0153', // œ
    0xBE: '\u0178' // Ÿ
};

const CP1252_OVERRIDES: Record<number, string> = {
    0x80: '\u20AC',
    0x82: '\u201A',
    0x83: '\u0192',
    0x84: '\u201E',
    0x85: '\u2026',
    0x86: '\u2020',
    0x87: '\u2021',
    0x88: '\u02C6',
    0x89: '\u2030',
    0x8A: '\u0160',
    0x8B: '\u2039',
    0x8C: '\u0152',
    0x8E: '\u017D',
    0x91: '\u2018',
    0x92: '\u2019',
    0x93: '\u201C',
    0x94: '\u201D',
    0x95: '\u2022',
    0x96: '\u2013',
    0x97: '\u2014',
    0x98: '\u02DC',
    0x99: '\u2122',
    0x9A: '\u0161',
    0x9B: '\u203A',
    0x9C: '\u0153',
    0x9E: '\u017E',
    0x9F: '\u0178'
};

export interface DecodedXmlBytes {
    text: string
    encoding: string
    encodingNotices: SchemaImportNotice[]
}

function malformed(): SchemaImportError {
    return new SchemaImportError(400, 'errors.schema.importMalformed');
}

function decodeUtf8Strict(bytes: Uint8Array): string {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function decodeSingleByteTable(bytes: Uint8Array, overrides: Record<number, string>): string {
    const chunks: string[] = [];
    const chunkSize = 8192;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const end = Math.min(bytes.length, offset + chunkSize);
        let chunk = '';
        for (let index = offset; index < end; index++) {
            const byte = bytes[index]!;
            chunk += overrides[byte] ?? String.fromCharCode(byte);
        }
        chunks.push(chunk);
    }
    return chunks.join('');
}

function decodeIso885915(bytes: Uint8Array): string {
    try {
        return new TextDecoder('iso-8859-15').decode(bytes);
    } catch {
        return decodeSingleByteTable(bytes, LATIN9_OVERRIDES);
    }
}

function decodeIso88591(bytes: Uint8Array): string {
    return decodeSingleByteTable(bytes, {});
}

function decodeWindows1252(bytes: Uint8Array): string {
    try {
        return new TextDecoder('windows-1252').decode(bytes);
    } catch {
        return decodeSingleByteTable(bytes, CP1252_OVERRIDES);
    }
}

function stripLeadingBom(text: string): string {
    return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function readAsciiHead(bytes: Uint8Array): string {
    let offset = 0;
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        offset = 3;
    }
    const end = Math.min(bytes.length, offset + 256);
    let head = '';
    for (let index = offset; index < end; index++) {
        const byte = bytes[index]!;
        if (byte < 0x80) {
            head += String.fromCharCode(byte);
        }
    }
    return head.trimStart();
}

function inspectDeclaredEncoding(head: string): string {
    const match = XML_DECL_ENCODING_PATTERN.exec(head);
    return match?.[1]?.toUpperCase() ?? 'UTF-8';
}

function hasHighBytes(bytes: Uint8Array): boolean {
    const start = bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF ? 3 : 0;
    for (let index = start; index < bytes.length; index++) {
        if (bytes[index]! >= 0x80) return true;
    }
    return false;
}

export function decodeXmlBytes(bytes: Uint8Array): DecodedXmlBytes {
    if (bytes.byteLength === 0) {
        throw malformed();
    }
    if (bytes.byteLength > MAX_SCHEMA_IMPORT_BYTES) {
        throw new SchemaImportError(413, 'errors.schema.importTooLarge');
    }

    // Reject null bytes, DEL, and disallowed C0 control characters (permit TAB, LF, CR only).
    for (let index = 0; index < bytes.length; index++) {
        const byte = bytes[index]!;
        if ((byte < 0x20 && byte !== 0x09 && byte !== 0x0A && byte !== 0x0D) || byte === 0x7F) {
            throw malformed();
        }
    }

    const head = readAsciiHead(bytes);
    const versionMatch = XML_DECL_VERSION_PATTERN.exec(head);
    if (versionMatch?.[1] && versionMatch[1] !== '1.0') {
        throw malformed();
    }

    const declared = inspectDeclaredEncoding(head);

    if (declared === 'ISO-8859-15' || declared === 'ISO8859-15' || declared === 'LATIN9' || declared === 'LATIN-9') {
        if (hasHighBytes(bytes)) {
            try {
                return {
                    text: stripLeadingBom(decodeUtf8Strict(bytes)),
                    encoding: 'utf-8',
                    encodingNotices: []
                };
            } catch {
                return {
                    text: stripLeadingBom(decodeIso885915(bytes)),
                    encoding: 'iso-8859-15',
                    encodingNotices: []
                };
            }
        }
        try {
            return {
                text: stripLeadingBom(decodeUtf8Strict(bytes)),
                encoding: 'ascii',
                encodingNotices: [{ code: 'encoding_loss_suspected' }]
            };
        } catch {
            throw malformed();
        }
    }

    if (declared === 'ISO-8859-1' || declared === 'ISO8859-1' || declared === 'LATIN1' || declared === 'LATIN-1') {
        if (hasHighBytes(bytes)) {
            try {
                return {
                    text: stripLeadingBom(decodeUtf8Strict(bytes)),
                    encoding: 'utf-8',
                    encodingNotices: []
                };
            } catch {
                return {
                    text: stripLeadingBom(decodeIso88591(bytes)),
                    encoding: 'iso-8859-1',
                    encodingNotices: []
                };
            }
        }
        try {
            return {
                text: stripLeadingBom(decodeUtf8Strict(bytes)),
                encoding: 'iso-8859-1',
                encodingNotices: []
            };
        } catch {
            throw malformed();
        }
    }

    if (declared === 'WINDOWS-1252' || declared === 'CP1252') {
        if (hasHighBytes(bytes)) {
            try {
                return {
                    text: stripLeadingBom(decodeUtf8Strict(bytes)),
                    encoding: 'utf-8',
                    encodingNotices: []
                };
            } catch {
                return {
                    text: stripLeadingBom(decodeWindows1252(bytes)),
                    encoding: 'windows-1252',
                    encodingNotices: []
                };
            }
        }
        try {
            return {
                text: stripLeadingBom(decodeUtf8Strict(bytes)),
                encoding: 'windows-1252',
                encodingNotices: []
            };
        } catch {
            throw malformed();
        }
    }

    if (declared === 'UTF-8' || declared === 'UTF8' || declared === 'US-ASCII' || declared === 'ASCII') {
        try {
            return {
                text: stripLeadingBom(decodeUtf8Strict(bytes)),
                encoding: 'utf-8',
                encodingNotices: []
            };
        } catch {
            throw malformed();
        }
    }

    throw malformed();
}

function toLocalName(tag: string): string {
    const colon = tag.indexOf(':');
    return (colon >= 0 ? tag.slice(colon + 1) : tag).toLowerCase();
}

function copySafeAttributes(rawAttributes: Record<string, string>): Record<string, string> {
    const attributes: Record<string, string> = {};
    let count = 0;
    for (const [key, value] of Object.entries(rawAttributes)) {
        count++;
        if (count > MAX_XML_ATTRIBUTES_PER_ELEMENT) {
            throw malformed();
        }
        if (value.length > MAX_XML_ATTRIBUTE_VALUE_CHARS || FORBIDDEN_DECODED_CONTROL_PATTERN.test(value)) {
            throw malformed();
        }
        if (UNSAFE_ATTRIBUTE_KEYS.has(key)) continue;
        attributes[key] = value;
    }
    return attributes;
}

export function parseXmlDocument(bytes: Uint8Array): ParsedXmlDocument {
    const decoded = decodeXmlBytes(bytes);

    // Fail-closed DTD/ENTITY/markup-declaration guard before XML parsing (XXE and entity-expansion protection).
    if (FORBIDDEN_DTD_OR_ENTITY_PATTERN.test(decoded.text)) {
        throw malformed();
    }

    const parser = new SaxesParser({ xmlns: false });
    const stack: XmlNode[] = [];
    let root: XmlNode | null = null;
    let elementCount = 0;
    let stripSubtreeDepth = 0;
    let currentTagAttrCount = 0;

    parser.on('xmldecl', (decl) => {
        if (decl.version && decl.version !== '1.0') {
            throw malformed();
        }
    });

    parser.on('doctype', () => {
        throw malformed();
    });

    parser.on('error', () => {
        throw malformed();
    });

    parser.on('opentagstart', () => {
        currentTagAttrCount = 0;
    });

    parser.on('attribute', (attr) => {
        currentTagAttrCount++;
        if (currentTagAttrCount > MAX_XML_ATTRIBUTES_PER_ELEMENT) {
            throw malformed();
        }
        if (attr.value.length > MAX_XML_ATTRIBUTE_VALUE_CHARS || FORBIDDEN_DECODED_CONTROL_PATTERN.test(attr.value)) {
            throw malformed();
        }
    });

    parser.on('opentag', (tag) => {
        elementCount++;
        if (elementCount > MAX_XML_ELEMENTS) {
            throw malformed();
        }

        if (stripSubtreeDepth > 0) {
            stripSubtreeDepth++;
            if (stack.length + stripSubtreeDepth - 1 > MAX_XML_DEPTH) {
                throw malformed();
            }
            return;
        }

        if (stack.length + 1 > MAX_XML_DEPTH) {
            throw malformed();
        }

        const localName = toLocalName(tag.name);
        const stripped = STRIPPED_SUBTREE_LOCAL_NAMES.has(localName);
        const node: XmlNode = {
            tag: tag.name,
            localName,
            attributes: stripped ? {} : copySafeAttributes(tag.attributes),
            children: [],
            text: ''
        };

        if (stripped) {
            stripSubtreeDepth = 1;
        }

        const parent = stack.at(-1);
        if (parent) {
            parent.children.push(node);
        } else {
            if (root !== null) {
                throw malformed();
            }
            root = node;
        }
        stack.push(node);
    });

    const appendText = (chunk: string) => {
        if (stripSubtreeDepth > 0) return;
        if (FORBIDDEN_DECODED_CONTROL_PATTERN.test(chunk)) {
            throw malformed();
        }
        const current = stack.at(-1);
        if (current) {
            if (current.text.length + chunk.length > MAX_XML_NODE_TEXT_CHARS) {
                throw malformed();
            }
            current.text += chunk;
        }
    };

    parser.on('text', appendText);
    parser.on('cdata', appendText);

    parser.on('closetag', () => {
        if (stripSubtreeDepth > 1) {
            stripSubtreeDepth--;
            return;
        }
        if (stripSubtreeDepth === 1) {
            stripSubtreeDepth = 0;
        }
        stack.pop();
    });

    try {
        parser.write(decoded.text);
        parser.close();
    } catch (error: unknown) {
        if (error instanceof SchemaImportError) {
            throw error;
        }
        throw malformed();
    }

    if (!root || stack.length !== 0 || stripSubtreeDepth !== 0) {
        throw malformed();
    }

    return {
        root,
        encoding: decoded.encoding,
        encodingNotices: decoded.encodingNotices,
        elementCount
    };
}

export function findChild(node: XmlNode | undefined, localName: string): XmlNode | undefined {
    if (!node) return undefined;
    const target = localName.toLowerCase();
    return node.children.find(child => child.localName === target);
}

export function findChildren(node: XmlNode | undefined, localName: string): XmlNode[] {
    if (!node) return [];
    const target = localName.toLowerCase();
    return node.children.filter(child => child.localName === target);
}

export function childText(node: XmlNode | undefined, localName: string): string {
    return findChild(node, localName)?.text ?? '';
}
