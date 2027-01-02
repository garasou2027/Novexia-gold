import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MusicStore,
  isAllowedSafeAudioFilename,
  isSafeAudioUrl,
} from './musicStore.ts';
import {
  DEFAULT_BUNDLED_TRACKS,
  DEFAULT_MUSIC_TRACK_DURATION_SEC,
  DEFAULT_MUSIC_TRACK_SIZE_BYTES,
  DEFAULT_MUSIC_TRACK_URL,
  DEFAULT_MUSIC_VOLUME,
  formatAudioTime,
  mergeMissingBundledTracks,
} from '../../src/music/types.ts';

describe('MusicStore & validation', () => {
  it('seeds the user uploaded MP3 tracks by default with 60% volume, duration, size, and looping enabled', () => {
    const store = new MusicStore({ disableDisk: true });
    const pub = store.getPublicPlaylist();
    assert.equal(pub.enabled, true);
    assert.equal(pub.defaultVolume, DEFAULT_MUSIC_VOLUME);
    assert.equal(pub.defaultVolume, 0.6);
    assert.equal(pub.loop, true);
    assert.equal(pub.updatedBy, 'system');
    assert.equal(pub.tracks.length, DEFAULT_BUNDLED_TRACKS.length);
    assert.equal(pub.tracks.length, 3);
    assert.equal(pub.tracks[0]?.url, DEFAULT_MUSIC_TRACK_URL);
    assert.equal(pub.tracks[0]?.isDefault, true);
    assert.equal(pub.tracks[0]?.enabled, true);
    assert.equal(pub.tracks[0]?.durationSec, DEFAULT_MUSIC_TRACK_DURATION_SEC);
    assert.equal(pub.tracks[0]?.sizeBytes, DEFAULT_MUSIC_TRACK_SIZE_BYTES);
    assert.equal(pub.tracks[1]?.title, 'Nethala Fi Rassi');
    assert.equal(pub.tracks[1]?.artist, 'Djalil Palermo ft RDB');
    assert.equal(
      pub.tracks[1]?.url,
      '/assets/aistudio/Djalil_Palermo_ft_RDB_-_Nethala_Fi_Rassi__Official_Music_Video__c9f587e1.mp3',
    );
    assert.equal(formatAudioTime(pub.tracks[1]?.durationSec), '3:27');
    assert.equal(pub.tracks[2]?.title, 'سكاتي');
    assert.equal(pub.tracks[2]?.url, '/assets/aistudio/______94a82ba4.mp3');
    assert.equal(formatAudioTime(pub.tracks[2]?.durationSec), '4:30');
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
    const baseCount = store.getPublicPlaylist().tracks.length;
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
    assert.equal(store.getPublicPlaylist().tracks.length, baseCount + 1);
    assert.equal(store.getPublicPlaylist().updatedBy, 'admin@test.com');

    // Move added track up one slot from the end
    const moved = store.moveTrack(added.id, 'up', 'admin@test.com');
    assert.equal(moved.tracks[baseCount - 1]?.id, added.id);

    // Move it back down, then promote with setTrackFirst
    const movedDown = store.moveTrack(added.id, 'down', 'admin@test.com');
    assert.equal(movedDown.tracks[baseCount]?.id, added.id);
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
    assert.equal(store.getPublicPlaylist().tracks.length, baseCount);
    assert.equal(store.getAdminOverview().tracks.length, baseCount + 1);

    // Clamp volume settings
    const updated = store.updateSettings({ defaultVolume: 1.5, enabled: true, loop: true }, 'admin@test.com');
    assert.equal(updated.defaultVolume, 1);

    // Delete track
    const afterDelete = store.deleteTrack(added.id, 'admin@test.com');
    assert.equal(afterDelete.tracks.length, baseCount);
  });

  it('merges missing bundled tracks without overriding existing or disabled Firestore entries', () => {
    const existing = [
      {
        id: DEFAULT_BUNDLED_TRACKS[0].id,
        url: DEFAULT_BUNDLED_TRACKS[0].url,
        order: 0,
        enabled: true,
      },
      {
        id: DEFAULT_BUNDLED_TRACKS[1].id,
        url: DEFAULT_BUNDLED_TRACKS[1].url,
        order: 1,
        enabled: false,
      },
    ];
    const merged = mergeMissingBundledTracks(existing, (seed, order) => ({
      id: seed.id,
      url: seed.url,
      order,
      enabled: true,
    }));
    assert.equal(merged.length, 3);
    assert.equal(merged[1]?.enabled, false);
    assert.equal(merged[2]?.id, 'bundled-skati');
    assert.equal(merged[2]?.enabled, true);
    assert.equal(merged[2]?.order, 2);
  });
});
