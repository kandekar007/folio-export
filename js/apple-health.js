import { formatDateKey, formatTimeShort } from './parsers.js';

// Zero-dependency streaming Apple Health export.xml & electrocardiograms/*.csv parser.
// Streams chunks from Blob / ReadableStream so multi-hundred-MB or multi-GB exports
// aggregate directly into daily vitals, paired blood pressure events, workouts, and ECGs
// without ever holding the full XML DOM or raw string in memory.

const RELEVANT_RECORD_TYPES = new Set([
  'HKQuantityTypeIdentifierHeartRate',
  'HKQuantityTypeIdentifierRestingHeartRate',
  'HKQuantityTypeIdentifierHeartRateVariabilitySDNN',
  'HKQuantityTypeIdentifierOxygenSaturation',
  'HKQuantityTypeIdentifierRespiratoryRate',
  'HKQuantityTypeIdentifierBloodPressureSystolic',
  'HKQuantityTypeIdentifierBloodPressureDiastolic',
  'HKQuantityTypeIdentifierBodyMass',
  'HKQuantityTypeIdentifierStepCount',
  'HKQuantityTypeIdentifierActiveEnergyBurned',
  'HKQuantityTypeIdentifierAppleExerciseTime',
  'HKCategoryTypeIdentifierSleepAnalysis',
]);

const ASLEEP_VALUES = new Set([
  'HKCategoryValueSleepAnalysisAsleep',
  'HKCategoryValueSleepAnalysisAsleepUnspecified',
  'HKCategoryValueSleepAnalysisAsleepCore',
  'HKCategoryValueSleepAnalysisAsleepDeep',
  'HKCategoryValueSleepAnalysisAsleepREM',
]);

const SEX_MAP = {
  HKBiologicalSexFemale: 'Female',
  HKBiologicalSexMale: 'Male',
  HKBiologicalSexOther: 'Other',
};

const BLOOD_TYPE_MAP = {
  HKBloodTypeAPositive: 'A+',
  HKBloodTypeANegative: 'A-',
  HKBloodTypeBPositive: 'B+',
  HKBloodTypeBNegative: 'B-',
  HKBloodTypeABPositive: 'AB+',
  HKBloodTypeABNegative: 'AB-',
  HKBloodTypeOPositive: 'O+',
  HKBloodTypeONegative: 'O-',
};

function decodeXmlEntities(str) {
  if (!str || !str.includes('&')) return str || '';
  return str
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function getAttr(tag, attrName) {
  const needle = `${attrName}="`;
  const idx = tag.indexOf(needle);
  if (idx === -1) return '';
  const start = idx + needle.length;
  const end = tag.indexOf('"', start);
  if (end === -1) return '';
  return decodeXmlEntities(tag.slice(start, end));
}

function parseHealthTimestamp(raw) {
  if (!raw) return NaN;
  // Format: "2026-10-14 07:32:18 -0500" or ISO string
  const iso = raw.length >= 25 && raw[10] === ' ' && raw[19] === ' '
    ? `${raw.slice(0, 10)}T${raw.slice(11, 19)}${raw.slice(20, 23)}:${raw.slice(23, 25)}`
    : raw.replace(' ', 'T');
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : Date.now();
}

function extractDateKey(raw) {
  if (raw && /^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const ts = parseHealthTimestamp(raw);
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function dateKeyToNoonTs(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0).getTime();
}

function formatWorkoutName(rawType) {
  const stripped = String(rawType || 'Workout').replace(/^HKWorkoutActivityType/, '');
  return stripped.replace(/([a-z])([A-Z])/g, '$1 $2').trim() || 'Workout';
}

function isWatchSource(sourceName) {
  return /watch/i.test(sourceName || '');
}

function createDayBucket(dateKey) {
  return {
    dateKey,
    hrSum: 0,
    hrCount: 0,
    hrMin: Infinity,
    hrMax: -Infinity,
    rhrSum: 0,
    rhrCount: 0,
    hrvSum: 0,
    hrvCount: 0,
    spo2Sum: 0,
    spo2Count: 0,
    spo2Min: Infinity,
    respSum: 0,
    respCount: 0,
    weightSum: 0,
    weightCount: 0,
    weightUnit: '',
    stepsBySource: new Map(),
    kcalBySource: new Map(),
    exerciseBySource: new Map(),
    sleepIntervals: [],
    bpReadings: [],
    workoutsCount: 0,
  };
}

function mergeIntervalsHours(intervals) {
  if (!intervals || intervals.length === 0) return null;
  const sorted = intervals
    .filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e > s)
    .sort((a, b) => a[0] - b[0]);
  if (!sorted.length) return null;

  let totalMs = 0;
  let curStart = sorted[0][0];
  let curEnd = sorted[0][1];
  for (let i = 1; i < sorted.length; i++) {
    const [s, e] = sorted[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      totalMs += curEnd - curStart;
      curStart = s;
      curEnd = e;
    }
  }
  totalMs += curEnd - curStart;
  const hrs = totalMs / 3600000;
  return hrs > 0.05 && hrs <= 24 ? Math.round(hrs * 100) / 100 : null;
}

// Deduplicate multi-device additive totals (Apple Watch + iPhone) by preferring Watch or single highest source.
function pickDeduplicatedSum(sourceMap) {
  if (!sourceMap || sourceMap.size === 0) return null;
  let watchBest = 0;
  let anyBest = 0;
  for (const [src, total] of sourceMap.entries()) {
    if (total > anyBest) anyBest = total;
    if (isWatchSource(src) && total > watchBest) watchBest = total;
  }
  const chosen = watchBest > 0 ? watchBest : anyBest;
  return chosen > 0 ? Math.round(chosen) : null;
}

export function classifyBloodPressure(sys, dia) {
  if (!Number.isFinite(sys) || !Number.isFinite(dia)) return null;
  if (sys >= 140 || dia >= 90) return { label: 'Stage 2 High', tone: 'stage2' };
  if (sys >= 130 || dia >= 80) return { label: 'Stage 1 High', tone: 'stage1' };
  if (sys >= 120 && dia < 80) return { label: 'Elevated', tone: 'elevated' };
  return { label: 'Normal', tone: 'normal' };
}

function computeAgeFromDob(dobStr) {
  if (!dobStr || !/^\d{4}-\d{2}-\d{2}/.test(dobStr)) return null;
  const [y, m, d] = dobStr.slice(0, 10).split('-').map(Number);
  const now = new Date();
  let age = now.getFullYear() - y;
  const monthDiff = (now.getMonth() + 1) - m;
  if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < d)) age -= 1;
  return age >= 0 && age < 130 ? age : null;
}

export function parseEcgCsvText(csvText, fileName = 'ecg.csv') {
  const lines = String(csvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const meta = {};
  let waveformStart = -1;
  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const comma = line.indexOf(',');
    if (comma === -1) {
      if (/^-?\d+(\.\d+)?$/.test(line)) {
        waveformStart = i;
        break;
      }
      continue;
    }
    const key = line.slice(0, comma).replace(/^"|"$/g, '').trim().toLowerCase();
    const val = line.slice(comma + 1).replace(/^"|"$/g, '').trim();
    if (key && !/^-?\d+(\.\d+)?$/.test(key)) {
      meta[key] = val;
    }
  }

  const recordedRaw = meta['recorded date'] || meta['date'] || '';
  const classification = meta['classification'] || 'ECG Recording';
  const symptoms = meta['symptoms'] || 'None';
  const device = meta['device'] || 'Apple Watch';
  const sampleRateStr = meta['sample rate'] || '';
  const softwareVersion = meta['software version'] || '';
  let avgHr = null;

  const hrKey = Object.keys(meta).find((k) => k.includes('heart rate'));
  if (hrKey) {
    const num = parseFloat(meta[hrKey]);
    if (Number.isFinite(num)) avgHr = Math.round(num);
  }

  // Fallback R-peak BPM estimation from waveform if header omitted avg HR
  if (avgHr === null && waveformStart !== -1) {
    const sr = parseFloat(sampleRateStr) || 512;
    const samples = [];
    for (let i = waveformStart; i < Math.min(lines.length, waveformStart + Math.round(sr * 30)); i++) {
      const v = parseFloat(lines[i]);
      if (Number.isFinite(v)) samples.push(v);
    }
    if (samples.length > sr * 4) {
      let maxV = -Infinity;
      let sumV = 0;
      for (const v of samples) {
        if (v > maxV) maxV = v;
        sumV += v;
      }
      const meanV = sumV / samples.length;
      const threshold = meanV + (maxV - meanV) * 0.55;
      const minGap = Math.round(sr * 0.35);
      const peaks = [];
      let lastPeak = -minGap;
      for (let i = 1; i < samples.length - 1; i++) {
        if (samples[i] > threshold && samples[i] >= samples[i - 1] && samples[i] >= samples[i + 1] && i - lastPeak >= minGap) {
          peaks.push(i);
          lastPeak = i;
        }
      }
      if (peaks.length >= 4) {
        const spanSec = (peaks[peaks.length - 1] - peaks[0]) / sr;
        const est = Math.round(((peaks.length - 1) / spanSec) * 60);
        if (est >= 35 && est <= 220) avgHr = est;
      }
    }
  }

  const ts = recordedRaw ? parseHealthTimestamp(recordedRaw) : Date.now();
  const dateKey = recordedRaw ? extractDateKey(recordedRaw) : extractDateKey(new Date(ts).toISOString());

  return {
    fileName,
    timestamp: ts,
    dateKey,
    dateDisplay: formatDateKey(ts),
    timeDisplay: formatTimeShort(ts),
    classification,
    symptoms: symptoms || 'None',
    avgHr,
    device,
    softwareVersion,
  };
}

export async function parseAppleHealthStream(readableStream, meta, options = {}) {
  const {
    totalBytes = 0,
    ecgEntries = [],
    onProgress = null,
  } = options;

  const profile = {
    dob: '',
    age: null,
    sex: '',
    bloodType: '',
    exportDate: '',
    sources: new Set(),
  };

  const days = new Map();
  const bpPending = new Map(); // timestampKey -> { sys, dia, ts, dateKey, source }
  const workouts = [];
  let activeWorkout = null;

  let totalXmlRecords = 0;
  let bytesRead = 0;
  let lastProgressAt = 0;

  function getDay(dateKey) {
    let bucket = days.get(dateKey);
    if (!bucket) {
      bucket = createDayBucket(dateKey);
      days.set(dateKey, bucket);
    }
    return bucket;
  }

  function processRecordTag(tag) {
    totalXmlRecords += 1;
    const type = getAttr(tag, 'type');
    if (!RELEVANT_RECORD_TYPES.has(type)) return;

    const startRaw = getAttr(tag, 'startDate');
    if (!startRaw) return;
    const source = getAttr(tag, 'sourceName') || 'Apple Health';
    profile.sources.add(source);

    if (type === 'HKCategoryTypeIdentifierSleepAnalysis') {
      const val = getAttr(tag, 'value');
      if (!ASLEEP_VALUES.has(val)) return;
      const endRaw = getAttr(tag, 'endDate') || startRaw;
      const startMs = parseHealthTimestamp(startRaw);
      const endMs = parseHealthTimestamp(endRaw);
      if (endMs > startMs && (endMs - startMs) <= 18 * 3600000) {
        const wakeDateKey = extractDateKey(endRaw);
        getDay(wakeDateKey).sleepIntervals.push([startMs, endMs]);
      }
      return;
    }

    const val = parseFloat(getAttr(tag, 'value'));
    if (!Number.isFinite(val)) return;
    const dateKey = extractDateKey(startRaw);
    const unit = getAttr(tag, 'unit');
    const bucket = getDay(dateKey);

    if (type === 'HKQuantityTypeIdentifierHeartRate') {
      if (val >= 25 && val <= 240) {
        bucket.hrSum += val;
        bucket.hrCount += 1;
        if (val < bucket.hrMin) bucket.hrMin = val;
        if (val > bucket.hrMax) bucket.hrMax = val;
      }
    } else if (type === 'HKQuantityTypeIdentifierRestingHeartRate') {
      if (val >= 25 && val <= 160) {
        bucket.rhrSum += val;
        bucket.rhrCount += 1;
      }
    } else if (type === 'HKQuantityTypeIdentifierHeartRateVariabilitySDNN') {
      if (val >= 1 && val <= 350) {
        bucket.hrvSum += val;
        bucket.hrvCount += 1;
      }
    } else if (type === 'HKQuantityTypeIdentifierOxygenSaturation') {
      const pct = val <= 1.5 ? val * 100 : val;
      if (pct >= 50 && pct <= 100) {
        bucket.spo2Sum += pct;
        bucket.spo2Count += 1;
        if (pct < bucket.spo2Min) bucket.spo2Min = pct;
      }
    } else if (type === 'HKQuantityTypeIdentifierRespiratoryRate') {
      if (val >= 4 && val <= 60) {
        bucket.respSum += val;
        bucket.respCount += 1;
      }
    } else if (type === 'HKQuantityTypeIdentifierBodyMass') {
      if (val > 10 && val < 600) {
        if (!bucket.weightUnit) bucket.weightUnit = unit || 'kg';
        let normalized = val;
        if (bucket.weightUnit === 'kg' && unit === 'lb') normalized = val * 0.45359237;
        else if (bucket.weightUnit === 'lb' && unit === 'kg') normalized = val / 0.45359237;
        bucket.weightSum += normalized;
        bucket.weightCount += 1;
      }
    } else if (type === 'HKQuantityTypeIdentifierStepCount') {
      if (val > 0 && val < 100000) {
        bucket.stepsBySource.set(source, (bucket.stepsBySource.get(source) || 0) + val);
      }
    } else if (type === 'HKQuantityTypeIdentifierActiveEnergyBurned') {
      const kcal = unit === 'kJ' ? val / 4.184 : val;
      if (kcal > 0 && kcal < 15000) {
        bucket.kcalBySource.set(source, (bucket.kcalBySource.get(source) || 0) + kcal);
      }
    } else if (type === 'HKQuantityTypeIdentifierAppleExerciseTime') {
      if (val > 0 && val < 1440) {
        bucket.exerciseBySource.set(source, (bucket.exerciseBySource.get(source) || 0) + val);
      }
    } else if (type === 'HKQuantityTypeIdentifierBloodPressureSystolic' || type === 'HKQuantityTypeIdentifierBloodPressureDiastolic') {
      const key = `${startRaw}|${source}`;
      let entry = bpPending.get(key);
      if (!entry) {
        entry = {
          ts: parseHealthTimestamp(startRaw),
          dateKey,
          source,
          sys: null,
          dia: null,
        };
        bpPending.set(key, entry);
      }
      if (type === 'HKQuantityTypeIdentifierBloodPressureSystolic') entry.sys = Math.round(val);
      else entry.dia = Math.round(val);
    }
  }

  function processLine(rawLine) {
    const line = rawLine.trim();
    if (!line || line[0] !== '<') return;

    if (line.startsWith('<Record ')) {
      processRecordTag(line);
      return;
    }

    if (line.startsWith('<Workout ')) {
      totalXmlRecords += 1;
      const startRaw = getAttr(line, 'startDate');
      const ts = parseHealthTimestamp(startRaw);
      const dateKey = extractDateKey(startRaw);
      const source = getAttr(line, 'sourceName') || 'Apple Watch';
      profile.sources.add(source);
      const duration = parseFloat(getAttr(line, 'duration'));
      const dist = parseFloat(getAttr(line, 'totalDistance'));
      const distUnit = getAttr(line, 'totalDistanceUnit') || '';
      const energy = parseFloat(getAttr(line, 'totalEnergyBurned'));
      const energyUnit = getAttr(line, 'totalEnergyBurnedUnit') || 'kcal';

      const w = {
        activity: formatWorkoutName(getAttr(line, 'workoutActivityType')),
        timestamp: ts,
        dateKey,
        dateDisplay: formatDateKey(ts),
        timeDisplay: formatTimeShort(ts),
        durationMin: Number.isFinite(duration) ? Math.round(duration * 10) / 10 : null,
        distance: Number.isFinite(dist) && dist > 0 ? Math.round(dist * 100) / 100 : null,
        distanceUnit: distUnit,
        kcal: Number.isFinite(energy) && energy > 0 ? Math.round(energyUnit === 'kJ' ? energy / 4.184 : energy) : null,
        source,
      };
      getDay(dateKey).workoutsCount += 1;
      workouts.push(w);
      activeWorkout = line.endsWith('/>') ? null : w;
      return;
    }

    if (activeWorkout) {
      if (line.startsWith('</Workout>')) {
        activeWorkout = null;
        return;
      }
      if (line.startsWith('<WorkoutStatistics ')) {
        const sType = getAttr(line, 'type');
        const sumVal = parseFloat(getAttr(line, 'sum'));
        const unit = getAttr(line, 'unit');
        if (Number.isFinite(sumVal) && sumVal > 0) {
          if (sType === 'HKQuantityTypeIdentifierActiveEnergyBurned' && !activeWorkout.kcal) {
            activeWorkout.kcal = Math.round(unit === 'kJ' ? sumVal / 4.184 : sumVal);
          } else if (sType.includes('Distance') && !activeWorkout.distance) {
            activeWorkout.distance = Math.round(sumVal * 100) / 100;
            activeWorkout.distanceUnit = unit || 'km';
          }
        }
        return;
      }
    }

    if (line.startsWith('<Me ')) {
      const dob = getAttr(line, 'HKCharacteristicTypeIdentifierDateOfBirth');
      const sex = getAttr(line, 'HKCharacteristicTypeIdentifierBiologicalSex');
      const blood = getAttr(line, 'HKCharacteristicTypeIdentifierBloodType');
      if (dob) {
        profile.dob = dob;
        profile.age = computeAgeFromDob(dob);
      }
      if (sex && SEX_MAP[sex]) profile.sex = SEX_MAP[sex];
      if (blood && BLOOD_TYPE_MAP[blood]) profile.bloodType = BLOOD_TYPE_MAP[blood];
      return;
    }

    if (line.startsWith('<ExportDate ')) {
      profile.exportDate = getAttr(line, 'value');
    }
  }

  // Stream decode UTF-8 in bounded chunks and split on '>' / '\n' safely
  const reader = readableStream.getReader();
  const decoder = new TextDecoder('utf-8');
  let carry = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytesRead += value.byteLength;
    const text = carry + decoder.decode(value, { stream: true });
    const lastNl = text.lastIndexOf('\n');
    let chunk;
    if (lastNl !== -1) {
      chunk = text.slice(0, lastNl);
      carry = text.slice(lastNl + 1);
    } else if (text.length > 65536) {
      // Fallback for minified single-line XML exports
      const lastGt = text.lastIndexOf('>');
      if (lastGt !== -1) {
        chunk = text.slice(0, lastGt + 1).replace(/></g, '>\n<');
        carry = text.slice(lastGt + 1);
      } else {
        carry = text;
        continue;
      }
    } else {
      carry = text;
      continue;
    }

    const lines = chunk.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.includes('><')) {
        const sub = l.replace(/></g, '>\n<').split('\n');
        for (let j = 0; j < sub.length; j++) processLine(sub[j]);
      } else {
        processLine(l);
      }
    }

    if (onProgress) {
      const now = performance.now();
      if (now - lastProgressAt > 120) {
        lastProgressAt = now;
        onProgress({
          stage: 'xml',
          bytesRead,
          totalBytes,
          recordsScanned: totalXmlRecords,
        });
        // Yield briefly to keep UI responsive on huge exports
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  }

  carry += decoder.decode();
  if (carry.trim()) {
    const tail = carry.replace(/></g, '>\n<').split('\n');
    for (const l of tail) processLine(l);
  }

  // Parse Apple Watch ECG CSV entries if present
  const ecgs = [];
  if (ecgEntries.length > 0) {
    let ecgsParsed = 0;
    for (const entry of ecgEntries.slice(0, 200)) {
      try {
        const csvText = await entry.getText();
        ecgs.push(parseEcgCsvText(csvText, entry.baseName));
        ecgsParsed += 1;
        if (onProgress) {
          onProgress({
            stage: 'ecg',
            bytesRead,
            totalBytes,
            recordsScanned: totalXmlRecords,
            ecgsParsed,
            ecgCount: ecgEntries.length,
          });
        }
      } catch {
        // Skip unreadable ECG file gracefully
      }
    }
  }

  // Pair Blood Pressure readings and attach daily averages
  const bpEvents = [];
  for (const bp of bpPending.values()) {
    if (bp.sys !== null || bp.dia !== null) {
      bpEvents.push(bp);
      getDay(bp.dateKey).bpReadings.push(bp);
    }
  }

  // Build daily rows & unified workspace items
  const sortedDateKeys = [...days.keys()].sort();
  const dailyRows = [];
  const items = [];
  let seq = 1;

  for (const dateKey of sortedDateKeys) {
    const b = days.get(dateKey);
    const hrAvg = b.hrCount ? Math.round(b.hrSum / b.hrCount) : null;
    const hrMin = b.hrCount ? Math.round(b.hrMin) : null;
    const hrMax = b.hrCount ? Math.round(b.hrMax) : null;
    const rhr = b.rhrCount ? Math.round(b.rhrSum / b.rhrCount) : null;
    const hrv = b.hrvCount ? Math.round(b.hrvSum / b.hrvCount) : null;
    const spo2 = b.spo2Count ? Math.round((b.spo2Sum / b.spo2Count) * 10) / 10 : null;
    const resp = b.respCount ? Math.round((b.respSum / b.respCount) * 10) / 10 : null;
    const weight = b.weightCount ? Math.round((b.weightSum / b.weightCount) * 10) / 10 : null;
    const weightUnit = b.weightUnit || 'kg';
    const steps = pickDeduplicatedSum(b.stepsBySource);
    const activeKcal = pickDeduplicatedSum(b.kcalBySource);
    const exerciseMin = pickDeduplicatedSum(b.exerciseBySource);
    const sleepHrs = mergeIntervalsHours(b.sleepIntervals);

    const pairedBp = b.bpReadings.filter((r) => r.sys !== null && r.dia !== null);
    const bpSys = pairedBp.length ? Math.round(pairedBp.reduce((s, r) => s + r.sys, 0) / pairedBp.length) : null;
    const bpDia = pairedBp.length ? Math.round(pairedBp.reduce((s, r) => s + r.dia, 0) / pairedBp.length) : null;

    const hasAnyDailyMetric = (
      hrAvg !== null || rhr !== null || hrv !== null || spo2 !== null ||
      resp !== null || weight !== null || steps !== null || activeKcal !== null ||
      sleepHrs !== null || bpSys !== null
    );
    if (!hasAnyDailyMetric) continue;

    const row = {
      dateKey,
      timestamp: dateKeyToNoonTs(dateKey),
      dateDisplay: formatDateKey(dateKeyToNoonTs(dateKey)),
      restingHr: rhr,
      hrAvg,
      hrMin,
      hrMax,
      hrv,
      bpSys,
      bpDia,
      spo2,
      respRate: resp,
      sleepHours: sleepHrs !== null ? Math.round(sleepHrs * 10) / 10 : null,
      steps,
      activeKcal,
      exerciseMin,
      weight,
      weightUnit,
      workoutCount: b.workoutsCount,
    };
    dailyRows.push(row);

    const parts = [];
    if (rhr !== null) parts.push(`Resting HR ${rhr} bpm`);
    if (hrAvg !== null) parts.push(`HR ${hrAvg} bpm (${hrMin}-${hrMax})`);
    if (hrv !== null) parts.push(`HRV ${hrv} ms`);
    if (bpSys !== null && bpDia !== null) parts.push(`BP ${bpSys}/${bpDia} mmHg`);
    if (spo2 !== null) parts.push(`SpO2 ${spo2}%`);
    if (row.sleepHours !== null) parts.push(`Sleep ${row.sleepHours.toFixed(1)} hrs`);
    if (steps !== null) parts.push(`${steps.toLocaleString('en-US')} steps`);
    if (activeKcal !== null) parts.push(`${activeKcal} kcal`);
    if (weight !== null) parts.push(`Weight ${weight} ${weightUnit}`);
    if (resp !== null) parts.push(`Resp ${resp}/min`);

    items.push({
      id: `ah-day-${seq++}`,
      index: seq,
      category: 'vitals',
      categoryLabel: 'Daily Vitals',
      sender: `Daily Vitals`,
      title: `Daily summary (${row.dateDisplay})`,
      sourceName: '',
      dateKey,
      timestamp: row.timestamp,
      dateDisplay: row.dateDisplay,
      timeDisplay: 'Daily avg',
      bodyText: parts.join(' | '),
      metrics: row,
      attachments: [],
      bookmarked: false,
    });
  }

  for (const bp of bpEvents) {
    const status = classifyBloodPressure(bp.sys, bp.dia);
    const reading = `${bp.sys ?? '--'}/${bp.dia ?? '--'} mmHg`;
    items.push({
      id: `ah-bp-${seq++}`,
      index: seq,
      category: 'bp',
      categoryLabel: 'Blood Pressure',
      sender: 'Blood Pressure',
      title: `${reading}${status ? ` (${status.label})` : ''}`,
      sourceName: bp.source,
      dateKey: bp.dateKey,
      timestamp: bp.ts,
      dateDisplay: formatDateKey(bp.ts),
      timeDisplay: formatTimeShort(bp.ts),
      bodyText: `${reading}${status ? ` (${status.label})` : ''}`,
      metrics: { sys: bp.sys, dia: bp.dia, status, source: bp.source },
      attachments: [],
      bookmarked: false,
    });
  }

  for (const w of workouts) {
    const distKm = w.distance !== null
      ? (w.distanceUnit === 'mi' ? Math.round(w.distance * 1.60934 * 100) / 100 : Math.round(w.distance * 100) / 100)
      : null;
    const bits = [];
    if (w.durationMin !== null) bits.push(`${w.durationMin} min`);
    if (w.distance !== null) bits.push(`${w.distance} ${w.distanceUnit || 'km'}`);
    if (w.kcal !== null) bits.push(`${w.kcal} kcal`);

    items.push({
      id: `ah-wo-${seq++}`,
      index: seq,
      category: 'workouts',
      categoryLabel: 'Workouts',
      sender: w.activity,
      title: w.activity,
      sourceName: w.source,
      dateKey: w.dateKey,
      timestamp: w.timestamp,
      dateDisplay: w.dateDisplay,
      timeDisplay: w.timeDisplay,
      bodyText: bits.join(' | ') || w.activity,
      metrics: { ...w, distanceKm: distKm, energyKcal: w.kcal },
      attachments: [],
      bookmarked: false,
    });
  }

  for (const ecg of ecgs) {
    const bits = [ecg.classification];
    if (ecg.avgHr !== null) bits.push(`${ecg.avgHr} bpm avg`);
    if (ecg.symptoms && ecg.symptoms.toLowerCase() !== 'none') bits.push(`Symptoms: ${ecg.symptoms}`);
    else bits.push('No symptoms logged');

    items.push({
      id: `ah-ecg-${seq++}`,
      index: seq,
      category: 'ecg',
      categoryLabel: 'Apple Watch ECG',
      sender: 'Apple Watch ECG',
      title: ecg.classification,
      sourceName: ecg.device,
      dateKey: ecg.dateKey,
      timestamp: ecg.timestamp,
      dateDisplay: ecg.dateDisplay,
      timeDisplay: ecg.timeDisplay,
      bodyText: bits.join(' | '),
      metrics: ecg,
      attachments: [],
      bookmarked: false,
    });
  }

  if (items.length === 0) {
    throw new Error('No supported Apple Health records (vitals, workouts, sleep, or ECGs) were found in this export.');
  }

  // Sort chronologically so date ranges and archival exports read cleanly
  items.sort((a, b) => a.timestamp - b.timestamp);
  items.forEach((it, idx) => { it.index = idx + 1; });

  const categoryCounts = new Map();
  for (const it of items) {
    categoryCounts.set(it.category, (categoryCounts.get(it.category) || 0) + 1);
  }
  const categoryOrder = [
    { id: 'vitals', label: 'Daily Vitals' },
    { id: 'bp', label: 'Blood Pressure' },
    { id: 'workouts', label: 'Workouts' },
    { id: 'ecg', label: 'Apple Watch ECG' },
  ];
  const categories = categoryOrder
    .filter((c) => (categoryCounts.get(c.id) || 0) > 0)
    .map((c) => ({ id: c.id, label: c.label, count: categoryCounts.get(c.id) }));

  return {
    type: 'apple_health',
    typeLabel: 'Apple Health',
    meta,
    profile: {
      dob: profile.dob,
      age: profile.age,
      sex: profile.sex,
      bloodType: profile.bloodType,
      exportDate: profile.exportDate,
      totalXmlRecords,
      sources: [...profile.sources].slice(0, 6),
    },
    stats: {
      recordsScanned: totalXmlRecords,
      dailyCount: dailyRows.length,
      bpCount: bpEvents.length,
      workoutsCount: workouts.length,
      ecgCount: ecgs.length,
    },
    dailyRows,
    items,
    facets: {
      categories,
      minDate: items[0].timestamp,
      maxDate: items[items.length - 1].timestamp,
    },
  };
}

export async function parseAppleHealthXmlText(xmlText, meta, ecgTexts = []) {
  const bytes = new TextEncoder().encode(xmlText);
  const stream = new Blob([bytes]).stream();
  const ecgEntries = ecgTexts.map((e, i) => ({
    baseName: e.fileName || `ecg_${i + 1}.csv`,
    async getText() { return e.csvText; },
  }));
  return parseAppleHealthStream(stream, meta, {
    totalBytes: bytes.byteLength,
    ecgEntries,
  });
}

// Recompute clinical summary stats for any filtered slice (workspace banner, Doctor PDF, AI Markdown)
export function computeHealthSummary(dataset, items) {
  if (!dataset || dataset.type !== 'apple_health') return null;

  const dateKeysInSlice = new Set(items.map((i) => i.dateKey).filter(Boolean));
  const dailySlice = (dataset.dailyRows || []).filter((r) => dateKeysInSlice.has(r.dateKey));
  const bpItems = items.filter((i) => i.category === 'bp' && i.metrics?.sys && i.metrics?.dia);
  const workoutItems = items.filter((i) => i.category === 'workouts');
  const ecgItems = items.filter((i) => i.category === 'ecg');

  const avg = (vals) => (vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null);
  const minVal = (vals) => (vals.length ? Math.min(...vals) : null);
  const maxVal = (vals) => (vals.length ? Math.max(...vals) : null);

  const rhrVals = dailySlice.map((r) => r.restingHr).filter((v) => v !== null);
  const hrAvgVals = dailySlice.map((r) => r.hrAvg).filter((v) => v !== null);
  const hrMinVals = dailySlice.map((r) => r.hrMin).filter((v) => v !== null);
  const hrMaxVals = dailySlice.map((r) => r.hrMax).filter((v) => v !== null);
  const hrvVals = dailySlice.map((r) => r.hrv).filter((v) => v !== null);
  const spo2Vals = dailySlice.map((r) => r.spo2).filter((v) => v !== null);
  const sleepVals = dailySlice.map((r) => r.sleepHours).filter((v) => v !== null);
  const stepVals = dailySlice.map((r) => r.steps).filter((v) => v !== null);
  const kcalVals = dailySlice.map((r) => r.activeKcal).filter((v) => v !== null);
  const weightRows = dailySlice.filter((r) => r.weight !== null);

  const bpSysVals = bpItems.length
    ? bpItems.map((b) => b.metrics.sys)
    : dailySlice.map((r) => r.bpSys).filter((v) => v !== null);
  const bpDiaVals = bpItems.length
    ? bpItems.map((b) => b.metrics.dia)
    : dailySlice.map((r) => r.bpDia).filter((v) => v !== null);

  const latestWeight = weightRows.length ? weightRows[weightRows.length - 1] : null;
  const firstWeight = weightRows.length ? weightRows[0] : null;
  const weightDelta = latestWeight && firstWeight && weightRows.length > 1
    ? Math.round((latestWeight.weight - firstWeight.weight) * 10) / 10
    : null;

  const workoutsTotalMin = Math.round(workoutItems.reduce((s, w) => s + (w.metrics?.durationMin || 0), 0));
  const ecgAbnormalCount = ecgItems.filter((e) => {
    const cls = String(e.metrics?.classification || '').toLowerCase();
    return cls && !cls.includes('sinus rhythm');
  }).length;

  const sortedDateKeys = [...dateKeysInSlice].sort();

  return {
    daysCount: dailySlice.length || dateKeysInSlice.size,
    startDate: sortedDateKeys[0] || '',
    endDate: sortedDateKeys[sortedDateKeys.length - 1] || '',
    restingHrAvg: rhrVals.length ? Math.round(avg(rhrVals)) : null,
    restingHrMin: rhrVals.length ? minVal(rhrVals) : null,
    restingHrMax: rhrVals.length ? maxVal(rhrVals) : null,
    hrAvg: hrAvgVals.length ? Math.round(avg(hrAvgVals)) : null,
    hrMin: hrMinVals.length ? minVal(hrMinVals) : null,
    hrMax: hrMaxVals.length ? maxVal(hrMaxVals) : null,
    hrvAvg: hrvVals.length ? Math.round(avg(hrvVals)) : null,
    bpAvgSys: bpSysVals.length ? Math.round(avg(bpSysVals)) : null,
    bpAvgDia: bpDiaVals.length ? Math.round(avg(bpDiaVals)) : null,
    bpPeakSys: bpSysVals.length ? maxVal(bpSysVals) : null,
    bpPeakDia: bpDiaVals.length ? maxVal(bpDiaVals) : null,
    bpCount: bpItems.length || bpSysVals.length,
    spo2Avg: spo2Vals.length ? Math.round(avg(spo2Vals) * 10) / 10 : null,
    spo2Min: spo2Vals.length ? Math.round(minVal(spo2Vals) * 10) / 10 : null,
    sleepAvg: sleepVals.length ? Math.round(avg(sleepVals) * 10) / 10 : null,
    stepsAvg: stepVals.length ? Math.round(avg(stepVals)) : null,
    activeKcalAvg: kcalVals.length ? Math.round(avg(kcalVals)) : null,
    latestWeight: latestWeight ? latestWeight.weight : null,
    weightUnit: latestWeight ? latestWeight.weightUnit : 'kg',
    weightDelta,
    workoutsCount: workoutItems.length,
    workoutsTotalMin,
    ecgCount: ecgItems.length,
    ecgAbnormalCount,
    ecgClassifications: [...new Set(ecgItems.map((e) => e.metrics?.classification).filter(Boolean))],
    dailySlice,
  };
}
