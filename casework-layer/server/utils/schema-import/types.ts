import type { FormSchema } from '~~/app/types/form';
import type { SchemaImportFormat, SchemaImportNotice, SchemaImportSummary } from '#shared/schema-file-import';

export interface XmlNode {
    tag: string
    localName: string
    attributes: Record<string, string>
    children: XmlNode[]
    text: string
}

export interface ParsedXmlDocument {
    root: XmlNode
    encoding: string
    encodingNotices: SchemaImportNotice[]
    elementCount: number
}

export interface SchemaImportAdapterResult {
    schema: FormSchema
    conditionalFields: number
    notices: SchemaImportNotice[]
}

export interface SchemaImportAdapter {
    readonly format: Exclude<SchemaImportFormat, 'json'>
    matches(doc: ParsedXmlDocument): boolean
    convert(doc: ParsedXmlDocument, options: { fileName?: string }): SchemaImportAdapterResult
}

export interface SchemaFileImportResult {
    title: string
    description: string
    definition: string
    importSummary?: SchemaImportSummary
}

export type SchemaImportErrorCode
    = | 'errors.schema.importMalformed'
      | 'errors.schema.importTooLarge'
      | 'errors.schema.importMedia'
      | 'errors.schema.importShape'
      | 'errors.schema.importEncrypted'
      | 'errors.schema.importUnsupportedXml';

export class SchemaImportError extends Error {
    readonly statusCode: number;
    readonly code: SchemaImportErrorCode;

    constructor(statusCode: number, code: SchemaImportErrorCode, message?: string) {
        super(message ?? code);
        this.name = 'SchemaImportError';
        this.statusCode = statusCode;
        this.code = code;
    }
}
