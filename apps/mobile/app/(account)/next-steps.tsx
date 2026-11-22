import {useCallback} from 'react';
import {router, useFocusEffect, useLocalSearchParams, useNavigation} from 'expo-router';
import {Notice, Screen} from '../../src/ui';

/** Preserve old links while retiring the normal Next Steps detour. */
export default function NextSteps() {
  const {memoryId} = useLocalSearchParams<{memoryId?: string}>();
  const navigation = useNavigation();
  useFocusEffect(useCallback(() => {
    if (typeof memoryId !== 'string' || !memoryId) {
      router.replace('/(account)');
      return;
    }
    const state = navigation.getState();
    const previous = state?.routes[(state?.index ?? 0) - 1];
    const previousId = (previous?.params as {id?: string} | undefined)?.id;
    if (previous?.name === 'memory/[id]' && previousId === memoryId) router.back();
    else router.replace({pathname: '/(account)/memory/[id]', params: {id: memoryId}});
  }, [memoryId, navigation]));
  return <Screen><Notice>Opening the saved memory…</Notice></Screen>;
}
