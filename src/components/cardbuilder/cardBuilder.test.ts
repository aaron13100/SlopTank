// SlopTank modification notice: added or changed by SlopTank on 2026-07-24, 2026-09-09, 2026-11-29.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import globalize from 'lib/globalize';
import { ServerConnections } from 'lib/jellyfin-apiclient';
import CookieSessionApiClient from 'lib/jellyfin-apiclient/CookieSessionApiClient';
import datetime from 'scripts/datetime';
import { ItemKind } from 'types/base/models/item-kind';
import type { ItemDto } from 'types/base/models/item-dto';
import type { CardOptions } from 'types/cardOptions';
import { CardShape } from 'utils/card';

import { getAirTimeText, getCardFooterText, getCardsHtml, getItemCountsHtml } from './cardBuilder';

const serverAddress = 'https://jellyfin.test.invalid';
const api = new CookieSessionApiClient(serverAddress, 'SlopTank Web Tests', '0.0.0-test', 'Vitest', 'test-runner-id');
const serverId = 'card-builder-tests';

function cardOptions(overrides: Partial<CardOptions> = {}): CardOptions {
    return { ...overrides };
}

function parseHtml(html: string) {
    const template = document.createElement('template');
    template.innerHTML = html;
    return template.content;
}

function footerLines(item: Partial<ItemDto>, options: CardOptions, isOuterFooter = true, overlayText = false) {
    const html = getCardFooterText(
        { Id: 'item-1', ServerId: serverId, Name: 'Item title', ...item },
        api,
        options,
        'cardFooter',
        '',
        { forceName: false, isOuterFooter, overlayText },
        { imgUrl: serverAddress + '/Items/item-1/Images/Primary' }
    );
    return Array.from(parseHtml(html).querySelectorAll('.cardText bdi'), line => line.textContent);
}

describe('card title', () => {
    it('shows the title when showTitle is truthy', () => {
        const item = { Type: ItemKind.Movie };

        expect(footerLines(item, { showTitle: true })).toEqual(['Item title']);
        expect(footerLines(item, { showTitle: 'auto' })).toEqual(['Item title']);
    });

    it('hides the title when showTitle is falsy for an unrelated item type', () => {
        const item = { Type: ItemKind.Movie };

        expect(footerLines(item, { showTitle: false })).toEqual([]);
        expect(footerLines(item, { showTitle: undefined })).toEqual([]);
    });

    it('always shows the title for photo albums and folders regardless of showTitle', () => {
        expect(footerLines({ Type: ItemKind.PhotoAlbum }, { showTitle: false })).toEqual(['Item title']);
        expect(footerLines({ Type: ItemKind.Folder }, { showTitle: undefined })).toEqual(['Item title']);
    });
});

describe('extra footer text', () => {
    const item = { Type: ItemKind.Movie };
    const options = cardOptions({ textLines: () => ['Additional text'] });

    it('inverts overlayText for the outer footer', () => {
        expect(footerLines(item, options, true, true)).toEqual([]);
        expect(footerLines(item, options, true, false)).toEqual(['Additional text']);
    });

    it('passes overlayText through unchanged when not the outer footer', () => {
        expect(footerLines(item, options, false, true)).toEqual(['Additional text']);
        expect(footerLines(item, options, false, false)).toEqual([]);
    });
});

describe('parent title placement', () => {
    const options = cardOptions({ showTitle: true, showParentTitle: true });

    function linesFor(type: ItemDto['Type']) {
        return footerLines({ Type: type, SeriesName: 'Parent title' }, options);
    }

    it('places the parent title underneath for music album, audio, and music video items', () => {
        expect(linesFor(ItemKind.MusicAlbum)).toEqual(['Item title', 'Parent title']);
        expect(linesFor(ItemKind.Audio)).toEqual(['Item title', 'Parent title']);
        expect(linesFor(ItemKind.MusicVideo)).toEqual(['Item title', 'Parent title']);
    });

    it('places the parent title first for other item types', () => {
        expect(linesFor(ItemKind.Movie)).toEqual(['Parent title', 'Item title']);
        expect(linesFor(ItemKind.Series)).toEqual(['Parent title', 'Item title']);
    });
});

describe('getItemCountsHtml()', () => {
    beforeAll(async () => {
        // Load the real string dictionary so assertions cover the actual
        // user-facing message text, not just translation keys.
        globalize.register({ name: 'core', strings: [{ lang: 'en-us', path: 'en-us.json' }] });
        globalize.defaultModule('core');
        await globalize.loadStrings('core');
    });

    it('returns the runtime for playlists', () => {
        const item = { Type: ItemKind.Playlist, RunTimeTicks: 12_000_000_000 } as ItemDto;

        expect(getItemCountsHtml(cardOptions(), item)).toBe('20 min');
    });

    it('joins movie, series, and episode counts for genres/studios, using singular text for 1', () => {
        const item = {
            Type: ItemKind.Genre,
            MovieCount: 1,
            SeriesCount: 2,
            EpisodeCount: 0
        } as ItemDto;

        expect(getItemCountsHtml(cardOptions(), item)).toBe('1 movie, 2 series');
    });

    it('joins album, song, and music video counts for music genres/artists', () => {
        const item = {
            Type: ItemKind.MusicGenre,
            AlbumCount: 3,
            SongCount: 1,
            MusicVideoCount: 2
        } as ItemDto;

        expect(getItemCountsHtml(cardOptions(), item)).toBe('3 albums, 1 song, 2 music videos');
    });

    it('uses the music-artist context to trigger album/song counts for a non-MusicGenre type', () => {
        const item = { Type: ItemKind.MusicArtist, AlbumCount: 5 } as ItemDto;

        expect(getItemCountsHtml(cardOptions({ context: 'MusicArtist' as CardOptions['context'] }), item)).toBe('5 albums');
    });

    it('returns the recursive episode count for series', () => {
        const item = { Type: ItemKind.Series, RecursiveItemCount: 12 } as ItemDto;

        expect(getItemCountsHtml(cardOptions(), item)).toBe('12 episodes');
    });

    it('returns an empty string for item types with no count rule', () => {
        const item = { Type: ItemKind.Movie } as ItemDto;

        expect(getItemCountsHtml(cardOptions(), item)).toBe('');
    });
});

describe('getAirTimeText()', () => {
    it('returns an empty string when the item has no StartDate', () => {
        expect(getAirTimeText({} as ItemDto, false, false)).toBe('');
    });

    it('returns just the display time when showAirDateTime is false', () => {
        const item = { StartDate: '2026-03-05T20:00:00.000Z' } as ItemDto;

        const expected = datetime.getDisplayTime(datetime.parseISO8601Date(item.StartDate));
        expect(getAirTimeText(item, false, false)).toBe(expected);
    });

    it('prefixes the date when showAirDateTime is true', () => {
        const item = { StartDate: '2026-03-05T20:00:00.000Z' } as ItemDto;

        const date = datetime.parseISO8601Date(item.StartDate);
        const expected = `${datetime.toLocaleDateString(date, { weekday: 'short', month: 'short', day: 'numeric' })} ${datetime.getDisplayTime(date)}`;
        expect(getAirTimeText(item, true, false)).toBe(expected);
    });

    it('appends the end time when EndDate is set and showAirEndTime is true', () => {
        const item = {
            StartDate: '2026-03-05T20:00:00.000Z',
            EndDate: '2026-03-05T21:00:00.000Z'
        } as ItemDto;

        const startExpected = datetime.getDisplayTime(datetime.parseISO8601Date(item.StartDate));
        const endExpected = datetime.getDisplayTime(datetime.parseISO8601Date(item.EndDate));
        expect(getAirTimeText(item, false, true)).toBe(`${startExpected} - ${endExpected}`);
    });

    it('does not append the end time when showAirEndTime is false', () => {
        const item = {
            StartDate: '2026-03-05T20:00:00.000Z',
            EndDate: '2026-03-05T21:00:00.000Z'
        } as ItemDto;

        const expected = datetime.getDisplayTime(datetime.parseISO8601Date(item.StartDate));
        expect(getAirTimeText(item, false, false)).toBe(expected);
    });
});

describe('card logo', () => {
    beforeAll(() => {
        api.updateServerInfo({
            Id: serverId,
            Name: 'SlopTank Web Tests',
            ManualAddress: serverAddress
        }, serverAddress);
        ServerConnections.addApiClient(api);
    });

    afterAll(() => ServerConnections.deleteServer(serverId));

    function getLogoUrl(item: ItemDto, options: CardOptions) {
        const html = getCardsHtml([item], {
            cardLayout: true,
            disableHoverMenu: true,
            disableIndicators: true,
            serverId,
            shape: CardShape.Portrait,
            width: 100,
            ...options
        });
        return parseHtml(html).querySelector('.cardFooterLogo')?.getAttribute('data-src');
    }

    it('returns an undefined logoUrl when there is no matching tag to render', () => {
        const item = { Id: 'item-1' } as ItemDto;

        expect(getLogoUrl(item, cardOptions())).toBeUndefined();
    });

    it('builds a channel logo URL from the channel primary image when showChannelLogo is set', () => {
        const item = {
            Id: 'item-1',
            ChannelId: 'channel-1',
            ChannelPrimaryImageTag: 'channel-tag'
        } as ItemDto;

        const logoUrl = getLogoUrl(item, cardOptions({ showChannelLogo: true }));

        expect(logoUrl).toContain('/Items/channel-1/Images/Primary');
        expect(Object.fromEntries(new URL(logoUrl || serverAddress).searchParams)).toEqual({
            tag: 'channel-tag',
            maxWidth: '160',
            quality: '82'
        });
    });

    it('builds a parent logo URL from ParentLogoItemId when showLogo is set', () => {
        const item = {
            Id: 'item-1',
            ParentLogoItemId: 'parent-1',
            ParentLogoImageTag: 'parent-tag'
        } as ItemDto;

        const logoUrl = getLogoUrl(item, cardOptions({ showLogo: true }));

        expect(logoUrl).toContain('/Items/parent-1/Images/Logo');
        expect(logoUrl).toContain('tag=parent-tag');
    });

    it('prefers the channel logo over the parent logo when both options are set', () => {
        const item = {
            Id: 'item-1',
            ChannelId: 'channel-1',
            ChannelPrimaryImageTag: 'channel-tag',
            ParentLogoItemId: 'parent-1',
            ParentLogoImageTag: 'parent-tag'
        } as ItemDto;

        const logoUrl = getLogoUrl(item, cardOptions({ showChannelLogo: true, showLogo: true }));

        expect(logoUrl).toContain('/Items/channel-1/Images/Primary');
    });
});
