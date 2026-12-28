import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MusicStore,
  isAllowedSafeAudioFilename,
  isSafeAudioUrl,
} from './musicStore.ts';
import {
  DEFAULT_MUSIC_TRACK_DURATION_SEC,
  DEFAULT_MUSIC_TRACK_SIZE_BYTES,
  DEFAULT_MUSIC_TRACK_URL,
  DEFAULT_MUSIC_VOLUME,
  formatAudioTime,
} from '../../src/music/types.ts';

describe('MusicStore & validation', () => {
  it('seeds the user uploaded MP3 track by default with 60% volume, duration, size, and looping enabled', () => {
    const store = new MusicStore({ disableDisk: true });
    const pub = store.getPublicPlaylist();
    assert.equal(pub.enabled, true);
    assert.equal(pub.defaultVolume, DEFAULT_MUSIC_VOLUME);
    assert.equal(pub.defaultVolume, 0.6);
    assert.equal(pub.loop, true);
    assert.equal(pub.updatedBy, 'system');
    assert.equal(pub.tracks.length, 1);
    assert.equal(pub.tracks[0]?.url, DEFAULT_MUSIC_TRACK_URL);
    assert.equal(pub.tracks[0]?.isDefault, true);
    assert.equal(pub.tracks[0]?.enabled, true);
    assert.equal(pub.tracks[0]?.durationSec, DEFAULT_MUSIC_TRACK_DURATION_SEC);
    assert.equal(pub.tracks[0]?.sizeBytes, DEFAULT_MUSIC_TRACK_SIZE_BYTES);
    assert.equal(formatAudioTime(DEFAULT_MUSIC_TRACK_DURATION_SEC), '1:04');
    assert.equal(formatAudioTime(undefined), '0:00');
  });

  it('validates safe audio URLs and filenames strictly', () => {
    assert.equal(isSafeAudioUrl('https://cdn.example.com/song.mp3'), true);
    assert.equal(isSafeAudioUrl('/assets/aistudio/track.mp3'), true);
    assert.equal(isSafeAudioUrl('/api/music/file/123-abc.mp3'), true);
    assert.equal(isSafeAudioUrl('http://insecure.example.com/song.mp3'), false);
    assert.equal(isSafeAudioUrl('javascript:alert(1)'), false);
    assert.equal(isSafeAudioUrl('/assets/../server.ts'), false);

    assert.equal(isAllowedSafeAudioFilename('1234-abcd-piano.mp3'), true);
    assert.equal(isAllowedSafeAudioFilename('../secret.mp3'), false);
    assert.equal(isAllowedSafeAudioFilename('script.js'), false);
    assert.equal(isAllowedSafeAudioFilename('folder/track.mp3'), false);
  });

  it('allows admin to add, edit, reorder, play-first, disable, update settings, and remove tracks', () => {
    const store = new MusicStore({ disableDisk: true });
    const added = store.addUrlTrack(
      {
        title: 'Gold Night',
        artist: 'DJ Test',
        url: 'https://cdn.example.com/gold.mp3',
        durationSec: 125.4,
      },
      'admin@test.com',
    );
    assert.equal(added.source, 'url');
    assert.equal(added.durationSec, 125.4);
    assert.equal(store.getPublicPlaylist().tracks.length, 2);
    assert.equal(store.getPublicPlaylist().updatedBy, 'admin@test.com');

    // Move second track up to index 0
    const moved = store.moveTrack(added.id, 'up', 'admin@test.com');
    assert.equal(moved.tracks[0]?.id, added.id);

    // Move it back down, then promote with setTrackFirst
    const movedDown = store.moveTrack(added.id, 'down', 'admin@test.com');
    assert.equal(movedDown.tracks[1]?.id, added.id);
    const first = store.setTrackFirst(added.id, 'admin@test.com');
    assert.equal(first.tracks[0]?.id, added.id);
    assert.equal(first.tracks[0]?.isDefault, true);
    assert.equal(first.tracks[1]?.isDefault, false);

    // Edit title & artist
    const edited = store.updateTrack(added.id, { title: 'Gold Dawn', artist: 'Novexia' }, 'admin@test.com');
    assert.equal(edited.title, 'Gold Dawn');
    assert.equal(edited.artist, 'Novexia');

    // Disable track -> hidden from public playlist, kept in admin overview
    store.updateTrack(added.id, { enabled: false }, 'admin@test.com');
    assert.equal(store.getPublicPlaylist().tracks.length, 1);
    assert.equal(store.getAdminOverview().tracks.length, 2);

    // Clamp volume settings
    const updated = store.updateSettings({ defaultVolume: 1.5, enabled: true, loop: true }, 'admin@test.com');
    assert.equal(updated.defaultVolume, 1);

    // Delete track
    const afterDelete = store.deleteTrack(added.id, 'admin@test.com');
    assert.equal(afterDelete.tracks.length, 1);
  });
});
