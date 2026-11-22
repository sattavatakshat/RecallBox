import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentRef} from 'react';
import {AccessibilityInfo, findNodeHandle, Pressable, View} from 'react-native';
import {router, useFocusEffect, useNavigation} from 'expo-router';
import {ActionOption, ApiError, Memory, ShoppingList, actionOptionsApi, learningApi, shoppingApi, tripApi} from './api';
import {useSession} from './session';
import {ShoppingDraftPreview} from './shopping-draft';
import {Button, Card, Icon, Notice, TextAction, Type, tokens, usePalette} from './ui';

// Stable priority for a future response with multiple eligible actions.
const priority: ActionOption['kind'][] = ['shopping', 'trip', 'learning'];
const copy = {
  shopping: {section: 'Useful for this recipe', title: 'Ingredients ready to collect', description: 'Ingredients found in your saved recipe.', action: 'Make shopping list', icon: 'shopping'},
  trip: {section: 'Useful for this trip idea', title: 'Save places for a trip', description: 'Keep this saved travel source as inspiration for a shortlist.', action: 'Start trip shortlist', icon: 'travel'},
  learning: {section: 'Useful for learning', title: 'Keep this in your learning queue', description: 'Return to this saved learning source when you are ready.', action: 'Add to learning queue', icon: 'learning'},
} as const;
type Eligibility = {context: string; option: ActionOption | null; version?: number};
type ActionCardProps = {
  memory: Memory; disabled: boolean; unavailable: boolean; onBusyChange: (value: boolean) => void;
  onRefreshMemory: () => Promise<Memory | undefined>;
};
function sourceContext(memory: Memory) {
  return `${memory.id}:${memory.version}:${memory.processing_state}:${memory.updated_at}`;
}
export function ContextualActionCard(props: ActionCardProps) {
  const {account} = useSession();
  return <SourceAction key={`${account?.id}:${props.memory.id}`} {...props}/>;
}
function SourceAction({memory, disabled, unavailable, onBusyChange, onRefreshMemory}: ActionCardProps) {
  const {authorized} = useSession();
  const auth = useRef(authorized); auth.current = authorized;
  const navigation = useNavigation();
  const p = usePalette();
  const context = sourceContext(memory);
  const currentContext = useRef(context); currentContext.current = context;
  const [eligibility, setEligibility] = useState<Eligibility | null>(null);
  const [error, setError] = useState(''), [lookupError, setLookupError] = useState('');
  const [actionError, setActionError] = useState<{message: string; refresh?: boolean} | null>(null);
  const [expanded, setExpanded] = useState(false), [busy, setBusy] = useState(false);
  const [existing, setExisting] = useState<ShoppingList | null>(null), [checkedList, setCheckedList] = useState(false);
  const [draft, setDraft] = useState<{lines: string[]; version: number} | null>(null);
  const generation = useRef(0), inFlight = useRef<string | null>(null), lock = useRef(false), alive = useRef(true);
  const listRequest = useRef<{epoch: number; result: Promise<ShoppingList | null | undefined>} | null>(null);
  const navigated = useRef(false);
  const state = useRef(eligibility); state.current = eligibility;
  const trigger = useRef<ComponentRef<typeof Pressable>>(null);
  useLayoutEffect(() => {alive.current = true; return () => {alive.current = false; generation.current += 1;};}, []);
  const lookup = useCallback(() => {
    const epoch = generation.current;
    if (listRequest.current?.epoch === epoch) return listRequest.current.result;
    const isCurrent = () => alive.current && generation.current === epoch && currentContext.current === context;
    setLookupError(''); setCheckedList(false);
    const result = auth.current(token => shoppingApi.forSource(token, memory.id))
      .then(({item}) => {
        if (!isCurrent()) return;
        setExisting(item); setCheckedList(true);
        return item;
      })
      .catch(() => {
        if (isCurrent()) setLookupError('Could not check for a saved shopping list. Retry before continuing.');
        return undefined;
      })
      .finally(() => {if (listRequest.current?.epoch === epoch) listRequest.current = null;});
    listRequest.current = {epoch, result};
    return result;
  }, [context, memory.id]);
  const load = useCallback(async () => {
    if (inFlight.current === context) return;
    inFlight.current = context;
    const epoch = ++generation.current;
    setEligibility(null); setError(''); setActionError(null); setExpanded(false);
    setExisting(null); setCheckedList(false); setLookupError('');
    try {
      const result = await auth.current(token => actionOptionsApi.forMemory(token, memory.id));
      if (!alive.current || generation.current !== epoch || currentContext.current !== context) return;
      const option = priority.map(kind => result.items.find(item => item.kind === kind)).find(Boolean) ?? null;
      setEligibility({context, option, version: result.source_version});
      if (option?.kind === 'shopping' && (result.source_version ?? memory.version) === memory.version) void lookup();
    } catch {
      if (alive.current && generation.current === epoch && currentContext.current === context) {
        setError('Could not check useful actions for this save.');
      }
    } finally {if (generation.current === epoch) inFlight.current = null;}
  }, [context, memory.id, memory.version, lookup]);
  useEffect(() => {
    if (!unavailable) void load();
    return () => {generation.current += 1; inFlight.current = null;};
  }, [load, unavailable]);
  // Refresh only the nonmutating existing-list lookup on return. Eligibility is
  // fetched again when the source context changes, not on every focus/render.
  useFocusEffect(useCallback(() => {navigated.current = false;}, []));
  useFocusEffect(useCallback(() => {
    const current = state.current;
    if (!unavailable && current?.context === context && current.option?.kind === 'shopping' && (current.version ?? memory.version) === memory.version) {
      void lookup();
    }
  }, [context, lookup, memory.version, unavailable]));
  function closeDraft() {
    setDraft(null);
    requestAnimationFrame(() => {const node = findNodeHandle(trigger.current); if (node) AccessibilityInfo.setAccessibilityFocus(node);});
  }
  function openList(list: ShoppingList) {
    if (!alive.current || !navigation.isFocused() || navigated.current) return;
    navigated.current = true;
    setExisting(list); setDraft(null); router.push({pathname: '/(account)/shopping/[id]', params: {id: list.id}});
  }
  async function refreshSource() {
    const latest = await onRefreshMemory();
    // Changed context triggers its own eligibility check.
    if (alive.current && latest && sourceContext(latest) === context) await load();
  }
  async function act() {
    const option = eligibility?.context === context ? eligibility.option : null;
    if (!option || disabled || unavailable || stale || actionError?.refresh || lock.current ||
      navigated.current || !navigation.isFocused()) return;
    lock.current = true; setBusy(true); setActionError(null); onBusyChange(true);
    try {
      if (option.kind === 'shopping') {
        // Opening a preview never calls POST, including when a prior attempt is uncertain.
        const found = await lookup();
        if (!alive.current || !navigation.isFocused() || currentContext.current !== context || found === undefined) return;
        if (found) openList(found);
        else if (!eligibility?.version || !option.evidence_lines.length) setActionError({message: 'A verified ingredient draft is unavailable. Check the saved source and retry.', refresh: true});
        else setDraft({lines: option.evidence_lines, version: eligibility.version});
      } else if (option.kind === 'trip') {
        // Existing server serialization and one-active-source constraint make retries safe.
        const trip = await auth.current(token => tripApi.create(token, memory.id));
        if (alive.current && navigation.isFocused() && !navigated.current) {
          navigated.current = true;
          router.push({pathname: '/(account)/trip/[id]', params: {id: trip.id}});
        }
      } else {
        await auth.current(token => learningApi.create(token, memory.id));
        if (alive.current && navigation.isFocused() && !navigated.current) {
          navigated.current = true;
          router.push('/(account)/learning');
        }
      }
    } catch (cause) {
      if (!alive.current || currentContext.current !== context) return;
      if (cause instanceof ApiError && [404, 410, 422].includes(cause.status)) {
        setActionError({message: 'Check the latest source before trying this action again.', refresh: true});
      } else {
        setActionError({message: 'The action could not be confirmed. Retrying reuses any existing saved result.'});
      }
    } finally {lock.current = false; if (alive.current) {setBusy(false); onBusyChange(false);}}
  }
  // Keep the local draft mounted even if eligibility changes while it is open.
  const preview = draft ? <ShoppingDraftPreview key="shopping-draft" memoryId={memory.id} sourceVersion={draft.version}
    lines={draft.lines} onClose={closeDraft} onCreated={openList}/> : null;
  if (unavailable) return <>{null}{preview}</>;
  const current = eligibility?.context === context ? eligibility : null;
  const stale = current?.version !== undefined && current.version !== memory.version;
  if (error) return <><View style={{gap: tokens.space.small}}><Notice kind="error">{error}</Notice><TextAction label="Retry checking actions" disabled={disabled} onPress={() => void load()}/></View>{preview}</>;
  if (stale || actionError?.refresh) return <><View style={{gap: tokens.space.small}}>
    <Notice>{stale ? 'The source changed. Refresh the memory to check for useful actions.' : actionError?.message}</Notice>
    <TextAction label="Refresh memory" disabled={disabled} onPress={() => void refreshSource()}/>
  </View>{preview}</>;
  const option = current?.option;
  if (!option) return <>{null}{preview}</>;
  const text = copy[option.kind];
  const lines = expanded ? option.evidence_lines.slice(0, 24) : [];
  return <><View style={{gap: tokens.space.compact}}>
    <Type variant="section">{text.section}</Type>
    <Card style={{gap: tokens.space.medium, backgroundColor: p.surface, borderColor: p.line, padding: tokens.space.medium}}>
      <View style={{flexDirection: 'row', alignItems: 'flex-start', gap: tokens.space.medium}}>
        <View style={{width: tokens.touch, height: tokens.touch, backgroundColor: p.iconSurface, borderRadius: tokens.radii.tile, alignItems: 'center', justifyContent: 'center'}}>
          <Icon name={text.icon} color={p.brand}/>
        </View>
        <View style={{flex: 1, gap: tokens.space.tiny}}>
          <Type variant="cardTitle">{text.title}</Type>
          <Type muted variant="secondary">{text.description}</Type>
          <Pressable accessibilityRole="button" accessibilityLabel="Why this action?" accessibilityState={{expanded}}
            onPress={() => setExpanded(value => !value)}
            style={{minHeight: tokens.touch, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: tokens.space.small}}>
            <Type variant="label" style={{color: p.accent, textDecorationLine: 'underline', flexShrink: 1}}>Why this action?</Type>
            <Icon name="down" color={p.accent} style={expanded ? {transform: [{rotate: '180deg'}]} : undefined}/>
          </Pressable>
        </View>
      </View>
      {expanded && <View style={{gap: tokens.space.small}}>
        <Type variant="label">Eligibility explanation</Type><Type selectable muted variant="secondary">{option.reason}</Type>
        {!!lines.length && <><Type variant="label">Saved source lines</Type>{lines.map((line, index) => <Type key={index} selectable muted variant="secondary">{line}</Type>)}</>}
      </View>}
      {option.kind === 'shopping' && !checkedList && !lookupError && <Notice>Checking for a saved shopping list…</Notice>}
      {!!lookupError && <><Notice>{lookupError}</Notice><TextAction label="Retry list lookup" disabled={busy || disabled} onPress={() => void lookup()}/></>}
      {actionError && <Notice kind="error">{actionError.message}</Notice>}
      <Button buttonRef={trigger} label={option.kind === 'shopping' && existing ? 'Open shopping list' : text.action}
        style={{borderRadius: tokens.radii.full}} busy={busy} disabled={disabled || (option.kind === 'shopping' && !checkedList)} onPress={() => void act()}/>
    </Card>
  </View>{preview}</>;
}
