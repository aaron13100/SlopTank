// SlopTank modification notice: added or changed by SlopTank on 2026-07-24, 2026-09-09, 2026-11-29.
import { ApiClient } from 'jellyfin-apiclient';
import { describe, expect, it } from 'vitest';

import { ItemKind } from 'types/base/models/item-kind';
import type { ItemDto } from 'types/base/models/item-dto';
import type { CardOptions } from 'types/cardOptions';
import { CardShape } from 'utils/card';

import { getCardImageUrl } from './cardBuilder';

function cardOptions(overrides: Partial<CardOptions> = {}): CardOptions {
    return { ...overrides };
}

describe('getCardImageUrl()', () => {
    const api = new ApiClient('https://jellyfin.test.invalid', 'SlopTank Web Tests', '0.0.0-test', 'Vitest', 'test-runner-id');

    function resolveImage(item: ItemDto, options: CardOptions = cardOptions(), shape?: CardShape) {
        return getCardImageUrl(item, api, options, shape);
    }

    it('returns no imgUrl when the item has no resolvable image at all', () => {
        const item = { Key: 'item-1', Id: 'item-1', Type: ItemKind.Movie } as ItemDto;

        const result = resolveImage(item);

        expect(result.imgUrl).toBeNull();
        expect(result.forceName).toBe(false);
        expect(result.coverImage).toBe(false);
    });

    it('defaults to the ImageTags.Primary image for a plain item', () => {
        const item = { Key: 'item-1', Id: 'item-1', Type: ItemKind.Movie, ImageTags: { Primary: 'primary-tag' } } as ItemDto;

        const result = resolveImage(item);

        expect(result.imgUrl).toContain('/Items/item-1/Images/Primary');
        expect(result.imgUrl).toContain('tag=primary-tag');
    });

    it('suppresses the Primary image for a childless Episode (falls through to the series image)', () => {
        const item = {
            Key: 'episode-1',
            Id: 'episode-1',
            Type: ItemKind.Episode,
            ChildCount: 0,
            ImageTags: { Primary: 'own-tag' },
            SeriesId: 'series-1',
            SeriesPrimaryImageTag: 'series-tag'
        } as ItemDto;

        const result = resolveImage(item);

        expect(result.imgUrl).toContain('/Items/series-1/Images/Primary');
        expect(result.imgUrl).toContain('tag=series-tag');
    });

    it('prefers the thumb image when cardOptions.preferThumb is set', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.Movie,
            ImageTags: { Primary: 'primary-tag', Thumb: 'thumb-tag' }
        } as ItemDto;

        const result = resolveImage(item, cardOptions({ preferThumb: true }));

        expect(result.imgUrl).toContain('/Items/item-1/Images/Thumb');
        expect(result.imgUrl).toContain('tag=thumb-tag');
    });

    it('falls back to the series thumb when preferThumb is set and inheritThumb is not disabled', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.MusicAlbum,
            SeriesId: 'series-1',
            SeriesThumbImageTag: 'series-thumb-tag'
        } as ItemDto;

        const result = resolveImage(item, cardOptions({ preferThumb: true }));

        expect(result.imgUrl).toContain('/Items/series-1/Images/Thumb');
        expect(result.imgUrl).toContain('tag=series-thumb-tag');
    });

    it('does not fall back to the series thumb when inheritThumb is explicitly false', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.MusicAlbum,
            SeriesId: 'series-1',
            SeriesThumbImageTag: 'series-thumb-tag'
        } as ItemDto;

        const result = resolveImage(item, cardOptions({ preferThumb: true, inheritThumb: false }));

        expect(result.imgUrl).toBeNull();
    });

    it('prefers the banner image when cardOptions.preferBanner is set', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.Movie,
            ImageTags: { Primary: 'primary-tag', Banner: 'banner-tag' }
        } as ItemDto;

        const result = resolveImage(item, cardOptions({ preferBanner: true }));

        expect(result.imgUrl).toContain('/Items/item-1/Images/Banner');
        expect(result.imgUrl).toContain('tag=banner-tag');
    });

    it('prefers the banner image when the card shape itself is Banner', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.Movie,
            ImageTags: { Primary: 'primary-tag', Banner: 'banner-tag' }
        } as ItemDto;

        const result = resolveImage(item, cardOptions(), CardShape.Banner);

        expect(result.imgUrl).toContain('/Items/item-1/Images/Banner');
    });

    it('prefers the disc image when cardOptions.preferDisc is set', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.MusicAlbum,
            ImageTags: { Primary: 'primary-tag', Disc: 'disc-tag' }
        } as ItemDto;

        const result = resolveImage(item, cardOptions({ preferDisc: true }));

        expect(result.imgUrl).toContain('/Items/item-1/Images/Disc');
        expect(result.imgUrl).toContain('tag=disc-tag');
    });

    it('falls back to the parent thumb image when cardOptions.inheritThumb is set', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.Episode,
            ParentThumbItemId: 'season-1',
            ParentThumbImageTag: 'season-thumb-tag'
        } as ItemDto;

        const result = resolveImage(item, cardOptions({ inheritThumb: true }));

        expect(result.imgUrl).toContain('/Items/season-1/Images/Thumb');
        expect(result.imgUrl).toContain('tag=season-thumb-tag');
    });

    it('falls back to the album primary image when there is no other match', () => {
        const item = {
            Key: 'track-1',
            Id: 'track-1',
            Type: ItemKind.Audio,
            AlbumId: 'album-1',
            AlbumPrimaryImageTag: 'album-tag'
        } as ItemDto;

        const result = resolveImage(item);

        expect(result.imgUrl).toContain('/Items/album-1/Images/Primary');
        expect(result.imgUrl).toContain('tag=album-tag');
    });

    it('falls back to the item backdrop image when there is no primary-family match', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.Movie,
            BackdropImageTags: [ 'backdrop-tag-1', 'backdrop-tag-2' ]
        } as ItemDto;

        const result = resolveImage(item);

        expect(result.imgUrl).toContain('/Items/item-1/Images/Backdrop');
        expect(result.imgUrl).toContain('tag=backdrop-tag-1');
    });

    it('extracts the matching blurhash for the resolved image type/tag', () => {
        const item = {
            Key: 'item-1',
            Id: 'item-1',
            Type: ItemKind.Movie,
            ImageTags: { Primary: 'primary-tag' },
            ImageBlurHashes: { Primary: { 'primary-tag': 'L6PZfSjE.AyE_3t7t7R**0o#DgR4' } }
        } as ItemDto;

        const result = resolveImage(item);

        expect(result.blurhash).toBe('L6PZfSjE.AyE_3t7t7R**0o#DgR4');
    });
});
