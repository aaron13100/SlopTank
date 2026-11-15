// SlopTank modification notice: added or changed by SlopTank on 2026-09-23, 2026-11-15.
import { createMemoryHistory } from 'history';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import loading from '../loading/loading';
import globalize from '../../lib/globalize';
import { appRouter } from '../router/appRouter';
import dom from '../../utils/dom';

import { submitUpdatedItem } from './metadataFormSubmission';

/**
 * The server boundary: an offline api client implementing exactly the
 * contract submitUpdatedItem uses (updateItem, ajax, getUrl), the same
 * production-seam approach as playbackmanager.test.js. A refused save
 * rejects with a real Response whose body is the server's ProblemDetails
 * JSON, because that is what the legacy apiclient's fetchWithFailover
 * rejects with on every HTTP error status.
 */
function offlineApiClient(updateItemResult) {
    return {
        getUrl: (path) => path,
        ajax: () => Promise.resolve({}),
        updateItem: () => updateItemResult
    };
}

function refusedResponse() {
    return new Response(
        JSON.stringify({
            title: 'content-mismatch',
            detail: "Current content for '/media/TV/The Pitt/Season 02' does not match capsule '6a466e1d'."
        }),
        { status: 409, statusText: 'Conflict', headers: { 'Content-Type': 'application/json' } }
    );
}

function editorForm() {
    const form = document.createElement('form');
    const contentType = document.createElement('select');
    contentType.id = 'selectContentType';
    contentType.value = '';
    form.appendChild(contentType);
    return form;
}

const item = { Id: 'item-1', Name: 'The Pitt' };

function loadingLayerActive() {
    const layer = document.querySelector('.docspinner');
    return layer !== null && layer.classList.contains('mdlSpinnerActive');
}

function alertDialog() {
    return document.querySelector('.formDialog');
}

describe('metadata form submission outcome reporting', () => {
    beforeAll(async () => {
        appRouter.initialize(createMemoryHistory());
        globalize.register({ name: 'core', strings: [{ lang: 'en-us', path: 'en-us.json' }] });
        globalize.defaultModule('core');
        await globalize.loadStrings('core');
    });

    afterEach(async () => {
        const dialog = alertDialog();
        const gotIt = dialog?.querySelector('button[data-id="ok"]');
        gotIt?.click();
        if (dialog) {
            dialog.dispatchEvent(new Event(dom.whichAnimationEvent()));
            await vi.waitFor(() => expect(alertDialog()).toBeNull());
        }
        loading.hide();
    });

    it('surfaces a refused save instead of leaving the spinner up forever', async () => {
        loading.show();
        expect(loadingLayerActive()).toBe(true);

        const saved = [];
        submitUpdatedItem(
            offlineApiClient(Promise.reject(refusedResponse())),
            editorForm(),
            item,
            { metadataEditorInfo: { ContentType: '' }, onSaved: () => saved.push(true) });

        await vi.waitFor(() => expect(alertDialog()).not.toBeNull());

        expect(loadingLayerActive()).toBe(false);
        expect(saved).toHaveLength(0);
        const dialog = alertDialog();
        expect(dialog.querySelector('.formDialogHeaderTitle').innerText).toBe(globalize.translate('HeaderError'));
        expect(dialog.querySelector('.text').textContent).toContain('content-mismatch');
        expect(dialog.querySelector('.text').textContent).toContain("does not match capsule '6a466e1d'");

        const gotIt = dialog.querySelector('button[data-id="ok"]');
        expect(gotIt.textContent).toBe(globalize.translate('ButtonGotIt'));
        gotIt.click();
        dialog.dispatchEvent(new Event(dom.whichAnimationEvent()));
        await vi.waitFor(() => expect(alertDialog()).toBeNull());
    });

    it('keeps the success path intact: toast framing, loading hidden, editor closed', async () => {
        loading.show();

        const saved = [];
        submitUpdatedItem(
            offlineApiClient(Promise.resolve({})),
            editorForm(),
            item,
            { metadataEditorInfo: { ContentType: '' }, onSaved: () => saved.push(true) });

        await vi.waitFor(() => expect(saved).toHaveLength(1));

        expect(alertDialog()).toBeNull();
        expect(loadingLayerActive()).toBe(false);
    });
});
