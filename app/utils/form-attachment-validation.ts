import type { ApplicationAttachmentUpload, FormField } from '~/types/form';
import type { FormFieldValidationIssue } from '~/utils/form-schema';
import { fileFieldMaxFiles, fileFieldMaxSizeBytes } from '~/utils/attachment-limits';

export type ClaimableAttachmentUpload = ApplicationAttachmentUpload & { claimToken: string };

export function isAttachmentUpload(value: unknown): value is ClaimableAttachmentUpload {
    return Boolean(
        value
        && typeof value === 'object'
        && !Array.isArray(value)
        && typeof (value as ApplicationAttachmentUpload).attachmentId === 'string'
        && typeof (value as ApplicationAttachmentUpload).claimToken === 'string'
        && typeof (value as ApplicationAttachmentUpload).fieldId === 'string'
    );
}

export function validateFileField(field: FormField, value: unknown): FormFieldValidationIssue[] {
    const uploads = Array.isArray(value) ? value.filter(isAttachmentUpload) : [];
    if (uploads.length === 0) {
        return field.required ? [{ code: 'required' }] : [];
    }
    const maxFiles = fileFieldMaxFiles(field);
    if (!Array.isArray(value) || uploads.length !== value.length || uploads.length > maxFiles) {
        return [{ code: 'fileMaxCount', value: maxFiles }];
    }
    const maxSizeBytes = fileFieldMaxSizeBytes(field);
    if (uploads.some(upload => upload.size > maxSizeBytes)) {
        return [{ code: 'fileMaxSize', value: maxSizeBytes }];
    }
    return [];
}
