import { JOB_KIND_LABELS, JOB_KINDS, SKILLS, US_STATES } from '@leta/core';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { routes } from '@/lib';
import { useTheme } from '@/theme';
import { Button, Chip, FormFooter, RadioGroup, Screen, Section, SelectField, SwitchRow, Text, TextField } from '@/ui';

const STATE_OPTIONS = Object.entries(US_STATES)
  .map(([code, name]) => ({ value: code, label: `${name} (${code})` }))
  .sort((a, b) => a.label.localeCompare(b.label));

const KIND_LABELS: Record<string, string> = JOB_KIND_LABELS;

const SORT_OPTIONS = [
  { value: 'relevance', label: 'Best match (relevance)' },
  { value: 'newest', label: 'Newest posted' },
  { value: 'pay', label: 'Highest hourly pay' },
];

const APPLY_MODE_OPTIONS = [
  { value: '', label: 'All opportunities' },
  { value: 'leta', label: 'Apply directly in Leta' },
  { value: 'external_guided', label: 'Guided external apply' },
  { value: 'external_direct', label: 'External platform link' },
];

function p(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
}

export function JobFiltersScreen() {
  const params = useLocalSearchParams<{
    q?: string;
    state?: string;
    skill?: string;
    kind?: string;
    remote?: string;
    min?: string;
    apply?: string;
    sort?: string;
  }>();
  const router = useRouter();
  const { space } = useTheme();

  const [q, setQ] = useState(p(params.q));
  const [state, setState] = useState<string | null>(p(params.state).toUpperCase() || null);
  const [skill, setSkill] = useState<string>(p(params.skill));
  const [kind, setKind] = useState<string>(p(params.kind));
  const [remote, setRemote] = useState(p(params.remote) === '1' || p(params.remote) === 'true');
  const [minHourly, setMinHourly] = useState(p(params.min));
  const [applyMode, setApplyMode] = useState<string>(p(params.apply));
  const [sort, setSort] = useState<string>(p(params.sort) || 'relevance');

  const apply = () => {
    const cleanMin = Number(minHourly.replace(/[^0-9.]/g, ''));
    router.replace(
      routes.jobs({
        q: q.trim() || undefined,
        state: state || undefined,
        skill: skill || undefined,
        kind: kind || undefined,
        remote: remote ? '1' : undefined,
        min: Number.isFinite(cleanMin) && cleanMin > 0 ? String(cleanMin) : undefined,
        apply: applyMode || undefined,
        sort: sort !== 'relevance' ? sort : undefined,
      })
    );
  };

  const reset = () => {
    setQ('');
    setState(null);
    setSkill('');
    setKind('');
    setRemote(false);
    setMinHourly('');
    setApplyMode('');
    setSort('relevance');
  };

  return (
    <Screen
      testID="job-filters-screen"
      footer={
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <View style={{ flex: 1 }}>
            <Button title="Reset" variant="secondary" fullWidth onPress={reset} testID="filters-reset" />
          </View>
          <View style={{ flex: 2 }}>
            <Button title="Show results" fullWidth onPress={apply} testID="filters-apply" />
          </View>
        </View>
      }
    >
      <Section title="Keywords or ZIP">
        <TextField
          label="Search query (optional)"
          value={q}
          onChangeText={setQ}
          placeholder="cat6, crimper, 24541, smart hands…"
          testID="filters-q"
        />
      </Section>

      <Section title="Apply method">
        <RadioGroup value={applyMode} options={APPLY_MODE_OPTIONS} onChange={setApplyMode} />
      </Section>

      <Section title="Job type">
        <View style={styles.chipWrap}>
          <Chip label="Any type" selected={!kind} onPress={() => setKind('')} />
          {JOB_KINDS.map((k) => (
            <Chip
              key={k}
              label={KIND_LABELS[k] ?? k}
              selected={kind === k}
              onPress={() => setKind(kind === k ? '' : k)}
              testID={`filter-kind-${k}`}
            />
          ))}
        </View>
      </Section>

      <Section title="Location & pay">
        <View style={{ gap: space.sm }}>
          <SelectField
            label="State"
            placeholder="All US states"
            value={state}
            options={[{ value: '', label: 'All US states' }, ...STATE_OPTIONS]}
            onChange={(v) => setState(v || null)}
            testID="filters-state"
          />
          <SwitchRow
            label="Remote or hybrid only"
            description="Include remote-capable IT support & dispatch roles"
            value={remote}
            onValueChange={setRemote}
            testID="filters-remote"
          />
          <TextField
            label="Minimum hourly pay ($/hr, optional)"
            value={minHourly}
            onChangeText={setMinHourly}
            keyboardType="decimal-pad"
            placeholder="e.g. 35"
            testID="filters-min-pay"
          />
        </View>
      </Section>

      <Section title="Skill focus">
        <View style={styles.chipWrap}>
          <Chip label="All skills" selected={!skill} onPress={() => setSkill('')} />
          {SKILLS.map((sk) => (
            <Chip
              key={sk.id}
              label={sk.label}
              selected={skill === sk.id}
              onPress={() => setSkill(skill === sk.id ? '' : sk.id)}
              testID={`filter-skill-${sk.id}`}
            />
          ))}
        </View>
      </Section>

      <Section title="Sort order">
        <RadioGroup value={sort} options={SORT_OPTIONS} onChange={setSort} />
      </Section>

      <FormFooter>
        <Text variant="caption" tone="muted">
          Adaptive search matches tools, ZIP codes, state names, and 1099 terms automatically.
        </Text>
      </FormFooter>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
