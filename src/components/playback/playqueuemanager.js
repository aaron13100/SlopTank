// SlopTank modification notice: added or changed by SlopTank on 2026-12-04, 2026-12-08, 2026-12-10.
import { randomInt } from '../../utils/number.ts';
import { PlaybackManagerError, PlaybackManagerErrorCode } from './playbackManagerError';

let currentId = 0;
function addUniquePlaylistItemId(item) {
    if (!item.PlaylistItemId) {
        item.PlaylistItemId = 'playlistItem' + currentId;
        currentId++;
    }
}

function findPlaylistIndex(playlistItemId, list) {
    for (let i = 0, length = list.length; i < length; i++) {
        if (list[i].PlaylistItemId === playlistItemId) {
            return i;
        }
    }

    return -1;
}

/**
 * Orders the live entries by their unshuffled positions. An entry without a
 * recorded position goes last, in play order.
 *
 * @param {Array<object>} playlist - The queue in play order.
 * @param {Array<string>} unshuffledOrder - PlaylistItemIds in unshuffled order.
 * @returns {Array<object>} A new array of the queue's entries in unshuffled order.
 */
function unshuffle(playlist, unshuffledOrder) {
    const position = new Map(unshuffledOrder.map((playlistItemId, index) => [playlistItemId, index]));
    const positionOf = item => position.get(item.PlaylistItemId) ?? position.size;

    return playlist.slice(0).sort((a, b) => positionOf(a) - positionOf(b));
}

/**
 * The local play queue. `_playlist`, the queue in play order, is the only
 * list of what the queue holds. While the queue is shuffled,
 * `_unshuffledOrder` records the live PlaylistItemIds in unshuffled order.
 * Turning shuffle off reorders the live entries. Shuffle is on exactly while
 * that order exists, including for an empty queue.
 */
class PlayQueueManager {
    constructor() {
        this._playlist = [];
        this._unshuffledOrder = null;
        this._repeatMode = 'RepeatNone';
    }

    getPlaylist() {
        return this._playlist.slice(0);
    }

    /**
     * Replaces the queue with a new title's items. The new queue plays in the
     * order given, so shuffle and repeat start off, which is what the player
     * controls show once it starts.
     *
     * @param {Array<object>} items - The new queue, in play order.
     */
    setPlaylist(items) {
        items = items.slice(0);
        items.forEach(addUniquePlaylistItemId);

        this.reset();
        this._playlist = items;
    }

    /**
     * Adds items to the end of the queue in both orders.
     *
     * @param {Array<object>} items - The items to add.
     */
    queue(items) {
        this.#enqueue(items, -1);
    }

    /**
     * Shuffles everything but the current entry, which moves to the front.
     * Shuffling again keeps the unshuffled order, including edits made while
     * shuffled.
     */
    shufflePlaylist() {
        if (!this._unshuffledOrder) {
            this._unshuffledOrder = this._playlist.map(item => item.PlaylistItemId);
        }

        const rest = this._playlist.slice(0);
        const currentIndex = this.getCurrentPlaylistIndex();
        const current = currentIndex === -1 ? [] : rest.splice(currentIndex, 1);

        for (let i = rest.length - 1; i > 0; i--) {
            const j = randomInt(0, i - 1);
            const temp = rest[i];
            rest[i] = rest[j];
            rest[j] = temp;
        }
        this._playlist = current.concat(rest);
    }

    sortShuffledPlaylist() {
        if (this._unshuffledOrder) {
            this._playlist = unshuffle(this._playlist, this._unshuffledOrder);
        }
        this._unshuffledOrder = null;
    }

    /**
     * Puts items in front of and behind a run of consecutive queue entries, in
     * play order, for a queue whose rest arrives after its first entry started.
     * The current entry stays current. When the queue is shuffled the new
     * items go into the unshuffled order at the run and are shuffled in with
     * everything after the current entry, as turning shuffle on would.
     *
     * @param {string} firstPlaylistItemId - The run's first entry.
     * @param {string} lastPlaylistItemId - The run's last entry (the first one again for a run of one).
     * @param {Array<object>} before - Items to put in front of the run.
     * @param {Array<object>} after - Items to put behind the run.
     * @returns {boolean} False when the run is no longer in the queue, so nothing changed.
     */
    insertAround(firstPlaylistItemId, lastPlaylistItemId, before, after) {
        const shuffled = this._unshuffledOrder !== null;
        const playOrder = shuffled ? unshuffle(this._playlist, this._unshuffledOrder) : this._playlist;
        const first = findPlaylistIndex(firstPlaylistItemId, playOrder);
        const last = findPlaylistIndex(lastPlaylistItemId, playOrder);

        if (first === -1 || last < first) {
            return false;
        }

        const added = before.concat(after);
        added.forEach(addUniquePlaylistItemId);

        arrayInsertAt(playOrder, last + 1, after);
        arrayInsertAt(playOrder, first, before);

        if (shuffled) {
            this._playlist = this._playlist.concat(added);
            this._unshuffledOrder = playOrder.map(item => item.PlaylistItemId);
            this.shufflePlaylist();
        }

        return true;
    }

    /**
     * Empties the queue, keeping the current entry unless asked not to.
     *
     * @param {boolean} [clearCurrentItem=false] - Remove the current entry too.
     */
    clearPlaylist(clearCurrentItem = false) {
        const currentItem = clearCurrentItem ? null : this.getCurrentItem();
        this._playlist = currentItem ? [currentItem] : [];
        if (this._unshuffledOrder) {
            this._unshuffledOrder = this._playlist.map(item => item.PlaylistItemId);
        }
    }

    /**
     * Puts items right after the current entry (at the end when nothing is
     * current). While shuffled they also go right after it in the unshuffled
     * order, so they still play next once shuffle is off.
     *
     * @param {Array<object>} items - The items to play next.
     */
    queueNext(items) {
        this.#enqueue(items, this.getCurrentPlaylistIndex());
    }

    #enqueue(items, currentIndex) {
        items.forEach(addUniquePlaylistItemId);
        arrayInsertAt(this._playlist, currentIndex === -1 ? this._playlist.length : currentIndex + 1, items);

        const order = this._unshuffledOrder;
        if (order) {
            const unshuffledIndex = currentIndex === -1 ? -1 : order.indexOf(this._playlist[currentIndex].PlaylistItemId);
            const index = unshuffledIndex === -1 ? order.length : unshuffledIndex + 1;
            arrayInsertAt(order, index, items.map(item => item.PlaylistItemId));
        }
    }

    getCurrentPlaylistIndex() {
        return findPlaylistIndex(this.getCurrentPlaylistItemId(), this._playlist);
    }

    getCurrentItem() {
        return this._playlist[this.getCurrentPlaylistIndex()] ?? null;
    }

    getCurrentPlaylistItemId() {
        return this._currentPlaylistItemId;
    }

    setPlaylistState(playlistItemId) {
        this._currentPlaylistItemId = playlistItemId;
    }

    setPlaylistIndex(playlistIndex) {
        if (playlistIndex < 0) {
            this.setPlaylistState(null);
        } else {
            this.setPlaylistState(this._playlist[playlistIndex].PlaylistItemId);
        }
    }

    removeFromPlaylist(playlistItemIds) {
        if (this._playlist.length <= playlistItemIds.length) {
            return {
                result: 'empty'
            };
        }

        const currentPlaylistItemId = this.getCurrentPlaylistItemId();
        const isCurrentIndex = playlistItemIds.indexOf(currentPlaylistItemId) !== -1;

        this._playlist = this._playlist.filter(item => !playlistItemIds.includes(item.PlaylistItemId));
        if (this._unshuffledOrder) {
            this._unshuffledOrder = this._unshuffledOrder.filter(id => !playlistItemIds.includes(id));
        }

        return {
            result: 'removed',
            isCurrentIndex: isCurrentIndex
        };
    }

    movePlaylistItem(playlistItemId, newIndex) {
        const playlist = this.getPlaylist();
        const oldIndex = findPlaylistIndex(playlistItemId, playlist);

        if (oldIndex === -1 || oldIndex === newIndex) {
            return {
                result: 'noop'
            };
        }

        if (newIndex >= playlist.length) {
            throw new PlaybackManagerError(PlaybackManagerErrorCode.PlaylistIndexOutOfRange, 'newIndex out of bounds');
        }

        moveInArray(playlist, oldIndex, newIndex);

        this._playlist = playlist;

        return {
            result: 'moved',
            playlistItemId: playlistItemId,
            newIndex: newIndex
        };
    }

    reset() {
        this._playlist = [];
        this._unshuffledOrder = null;
        this._currentPlaylistItemId = null;
        this._repeatMode = 'RepeatNone';
    }

    setRepeatMode(value) {
        const repeatModes = ['RepeatOne', 'RepeatAll', 'RepeatNone'];
        if (repeatModes.includes(value)) {
            this._repeatMode = value;
        } else {
            throw new TypeError('invalid value provided for setRepeatMode');
        }
    }

    getRepeatMode() {
        return this._repeatMode;
    }

    setShuffleMode(value) {
        switch (value) {
            case 'Shuffle':
                this.shufflePlaylist();
                break;
            case 'Sorted':
                this.sortShuffledPlaylist();
                break;
            default:
                throw new TypeError('invalid value provided to setShuffleMode');
        }
    }

    toggleShuffleMode() {
        this.setShuffleMode(this.getShuffleMode() === 'Shuffle' ? 'Sorted' : 'Shuffle');
    }

    getShuffleMode() {
        return this._unshuffledOrder ? 'Shuffle' : 'Sorted';
    }

    getNextItemInfo() {
        let newIndex;
        const playlist = this.getPlaylist();
        const playlistLength = playlist.length;

        switch (this.getRepeatMode()) {
            case 'RepeatOne':
                newIndex = this.getCurrentPlaylistIndex();
                break;
            case 'RepeatAll':
                newIndex = this.getCurrentPlaylistIndex() + 1;
                if (newIndex >= playlistLength) {
                    newIndex = 0;
                }
                break;
            default:
                newIndex = this.getCurrentPlaylistIndex() + 1;
                break;
        }

        if (newIndex < 0 || newIndex >= playlistLength) {
            return null;
        }

        const item = playlist[newIndex];

        if (!item) {
            return null;
        }

        return {
            item: item,
            index: newIndex
        };
    }
}

function arrayInsertAt(list, index, items) {
    if (items.length === 0) {
        return;
    }

    const previousLength = list.length;
    // Keep large queue batches out of the function argument list.
    list.length += items.length;
    list.copyWithin(index + items.length, index, previousLength);
    for (let offset = 0; offset < items.length; offset++) {
        list[index + offset] = items[offset];
    }
}

function moveInArray(array, from, to) {
    array.splice(to, 0, array.splice(from, 1)[0]);
}

export default PlayQueueManager;
