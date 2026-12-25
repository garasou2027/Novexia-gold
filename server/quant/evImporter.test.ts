import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { processEvJsonGzUpload } from './evImporter.ts';

function makeBar(tsSec: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ts: tsSec,
    o: 2060.0,
    h: 2061.0,
    l: 2059.5,
    c: 2060.4,
    ao: 2060.3,
    ah: 2061.3,
    al: 2059.8,
    ac: 2060.7,
    v: 42.5,
    ...overrides,
  };
}

function gzJson(payload: unknown): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
}

describe('EV Trading Labs (.json.gz) manual historical importer', () => {
  const jan2_1000 = Math.floor(Date.UTC(2024, 0, 2, 10, 0, 0) / 1000);
  const apr1_1000 = Math.floor(Date.UTC(2024, 3, 1, 10, 0, 0) / 1000);

  it('decompresses, inspects schema, slices Q1 2024 pilot, detects duplicates, and computes real Bid/Ask spreads', () => {
    const records = [
      makeBar(jan2_1000, { o: 2060.0, h: 2061.0, l: 2059.5, c: 2060.4, ao: 2060.3, ah: 2061.3, al: 2059.8, ac: 2060.7 }),
      makeBar(jan2_1000 + 60, { o: 2060.4, h: 2061.2, l: 2060.1, c: 2060.9, ao: 2060.9, ah: 2061.7, al: 2060.6, ac: 2061.4 }),
      makeBar(jan2_1000), // duplicate timestamp
      makeBar(apr1_1000), // outside Q1 2024 pilot -> ignored
    ];
    const raw = gzJson(records);
    const expectedSha = crypto.createHash('sha256').update(raw).digest('hex');

    const { report, bars } = processEvJsonGzUpload({
      rawBytes: raw,
      filename: 'XAUUSD_2024_M1.json.gz',
      pilotMonths: ['2024-01', '2024-02', '2024-03'],
      expectedBars: 4,
      expectedSizeBytes: raw.length,
      expectedSha256: expectedSha,
      persistReport: false,
    });

    assert.equal(report.status, 'COMMITTED');
    assert.equal(report.wasGzip, true);
    assert.equal(report.totalRecordsInFile, 4);
    assert.equal(report.outOfPilotRecordsIgnored, 1);
    assert.equal(report.importedRecords, 2);
    assert.equal(report.pairedBidAskRecords, 2);
    assert.equal(report.duplicateRecords, 1);
    assert.equal(report.invalidOhlcRecords, 0);
    assert.equal(report.bidAskConsistency.pairedPct, 100);
    assert.equal(report.bidAskConsistency.inversionsDetected, 0);
    assert.equal(report.spreadStatistics.available, true);
    assert.equal(report.spreadStatistics.mean, 0.4);
    assert.equal(report.schemaInspection.schemaMatchesEvSpec, true);
    assert.equal(report.schemaInspection.hasBidOhlc, true);
    assert.equal(report.schemaInspection.hasAskOhlc, true);
    assert.deepEqual(report.schemaInspection.detectedTsUnits, ['unix_seconds']);
    assert.equal(report.providerMetadataComparison.barsDelta, 0);
    assert.equal(report.providerMetadataComparison.sizeDeltaBytes, 0);
    assert.equal(report.providerMetadataComparison.sha256Match, true);
    assert.equal(report.remainingYearsImported, false);
    assert.match(report.parquetExportStatus, /PARQUET_EXPORT_PENDING_PYTHON_PYARROW/);
    assert.equal(bars.length, 2);
    assert.equal(bars[0]!.timestampMs, jan2_1000 * 1000);
    assert.equal(report.firstTimestampUtc, '2024-01-02T10:00:00.000Z');
    assert.equal(report.lastTimestampUtc, '2024-01-02T10:01:00.000Z');
    assert.ok(report.missingCandlesUnexpectedMinutes > 0);
  });

  it('strictly rejects the entire file when any Bid or Ask OHLC record is invalid', () => {
    const raw = gzJson([
      makeBar(jan2_1000),
      makeBar(jan2_1000 + 60, { h: 2050.0 }), // high < open/low/close
    ]);

    const { report, bars } = processEvJsonGzUpload({
      rawBytes: raw,
      filename: 'corrupt.json.gz',
      persistReport: false,
    });

    assert.equal(report.status, 'REJECTED_INVALID_OHLC');
    assert.equal(report.invalidOhlcRecords, 1);
    assert.equal(report.importedRecords, 0);
    assert.equal(report.parquetExportStatus, 'SKIPPED_REJECTED');
    assert.equal(bars.length, 0);
  });

  it('rejects files when SHA-256 does not match expected checksum', () => {
    const raw = gzJson([makeBar(jan2_1000)]);
    const { report, bars } = processEvJsonGzUpload({
      rawBytes: raw,
      filename: 'XAUUSD_2024.json.gz',
      expectedSha256: '0'.repeat(64),
      persistReport: false,
    });
    assert.equal(report.status, 'REJECTED_CHECKSUM_MISMATCH');
    assert.equal(bars.length, 0);
  });

  it('rejects files missing required EV Trading Labs schema fields', () => {
    const raw = gzJson([{ timestamp: jan2_1000, close: 2060 }]);
    const { report, bars } = processEvJsonGzUpload({
      rawBytes: raw,
      filename: 'wrong_schema.json.gz',
      persistReport: false,
    });
    assert.equal(report.status, 'REJECTED_INVALID_SCHEMA');
    assert.equal(report.schemaInspection.schemaMatchesEvSpec, false);
    assert.equal(bars.length, 0);
  });

  it('accepts metadata wrapper objects and never fabricates Ask prices or spreads when Ask is absent', () => {
    const raw = gzJson({
      symbol: 'XAUUSD',
      timeframe: 'M1',
      data: [
        { ts: jan2_1000, o: 2060.0, h: 2060.8, l: 2059.7, c: 2060.2, v: 15 },
      ],
    });
    const { report, bars } = processEvJsonGzUpload({
      rawBytes: raw,
      filename: 'bid_only.json.gz',
      persistReport: false,
    });
    assert.equal(report.status, 'COMMITTED');
    assert.equal(report.schemaInspection.containerKind, 'json_wrapper.data');
    assert.equal(report.schemaInspection.hasAskOhlc, false);
    assert.equal(report.pairedBidAskRecords, 0);
    assert.equal(report.spreadStatistics.available, false);
    assert.equal(report.spreadStatistics.mean, null);
    assert.equal(bars[0]!.askClose, undefined);
    assert.equal(bars[0]!.spread, undefined);
  });

  it('counts Bid/Ask inversions honestly and rejects corrupted gzip payloads', () => {
    const invertedRaw = gzJson([
      makeBar(jan2_1000, { o: 2060.0, h: 2061.0, l: 2059.5, c: 2060.5, ao: 2059.9, ah: 2060.9, al: 2059.4, ac: 2060.2 }),
    ]);
    const invRes = processEvJsonGzUpload({
      rawBytes: invertedRaw,
      filename: 'inverted.json.gz',
      persistReport: false,
    });
    assert.equal(invRes.report.status, 'COMMITTED');
    assert.equal(invRes.report.bidAskConsistency.inversionsDetected, 1);
    assert.equal(invRes.report.spreadStatistics.available, false);

    const badGz = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]);
    const badRes = processEvJsonGzUpload({
      rawBytes: badGz,
      filename: 'bad.json.gz',
      persistReport: false,
    });
    assert.equal(badRes.report.status, 'REJECTED_INVALID_SCHEMA');
    assert.match(badRes.report.reason ?? '', /GZIP/i);
  });

  it('supports preview mode with monthly breakdown and sample rows without returning bars to ingest', () => {
    const feb1_1200 = Math.floor(Date.UTC(2024, 1, 1, 12, 0, 0) / 1000);
    const mar4_0900 = Math.floor(Date.UTC(2024, 2, 4, 9, 0, 0) / 1000);
    const raw = gzJson([
      makeBar(jan2_1000),
      makeBar(feb1_1200),
      makeBar(mar4_0900),
      makeBar(apr1_1000), // out of pilot -> ignored
    ]);

    const { report, bars } = processEvJsonGzUpload({
      rawBytes: raw,
      filename: 'XAUUSD_2024.json.gz',
      mode: 'preview',
      pilotMonths: ['2024-01', '2024-02', '2024-03'],
      persistReport: false,
    });

    assert.equal(report.status, 'PREVIEW_READY');
    assert.equal(report.mode, 'preview');
    assert.equal(report.pilotLockedToQ1_2024, true);
    assert.equal(report.previewReadyRecords, 3);
    assert.equal(report.importedRecords, 0);
    assert.equal(report.outOfPilotRecordsIgnored, 1);
    assert.equal(bars.length, 0);
    assert.equal(report.monthlyBreakdown.length, 3);
    assert.equal(report.monthlyBreakdown[0]!.month, '2024-01');
    assert.equal(report.monthlyBreakdown[0]!.barCount, 1);
    assert.equal(report.monthlyBreakdown[1]!.month, '2024-02');
    assert.equal(report.monthlyBreakdown[1]!.barCount, 1);
    assert.equal(report.monthlyBreakdown[2]!.month, '2024-03');
    assert.equal(report.monthlyBreakdown[2]!.barCount, 1);
    assert.equal(report.samplePreviewRows.first.length, 3);
    assert.equal(report.samplePreviewRows.first[0]!.tsUtc, '2024-01-02T10:00:00.000Z');
  });
});
