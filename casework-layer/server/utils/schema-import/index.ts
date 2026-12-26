import { formcycleSchemaImportAdapter } from './adapters/formcycle';
import { waimeaSchemaImportAdapter } from './adapters/waimea';
import { xsdSchemaImportAdapter } from './adapters/xsd';
import { finalizeImportedXmlSchema } from './builder';
import { SchemaImportError, type SchemaFileImportResult, type SchemaImportAdapter } from './types';
import { parseXmlDocument } from './xml-admission';

export const SCHEMA_IMPORT_ADAPTERS: readonly SchemaImportAdapter[] = [
    waimeaSchemaImportAdapter,
    xsdSchemaImportAdapter,
    formcycleSchemaImportAdapter
];

export function importXmlSchemaBytes(
    bytes: Uint8Array,
    options?: { fileName?: string }
): SchemaFileImportResult {
    const doc = parseXmlDocument(bytes);
    const adapter = SCHEMA_IMPORT_ADAPTERS.find(candidate => candidate.matches(doc));
    if (!adapter) {
        throw new SchemaImportError(422, 'errors.schema.importUnsupportedXml');
    }

    const converted = adapter.convert(doc, { fileName: options?.fileName });
    return finalizeImportedXmlSchema(
        {
            ...converted,
            notices: [...doc.encodingNotices, ...converted.notices]
        },
        adapter.format,
        options?.fileName
    );
}
