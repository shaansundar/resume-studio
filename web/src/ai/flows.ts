import { useStore } from '../store';
import { useUi } from '../ui-state';
import { BLANK_STARTER } from './linkedin';
import { useAi } from './store';

/** A blank resume plus the Copilot interview, which asks questions and writes the draft from the answers. */
export async function startBlankInterview() {
  await useStore.getState().createResume({ title: 'My resume', markdown: BLANK_STARTER });
  useUi.getState().set({ inspectorOpen: true, inspectorTab: 'copilot' });
  await useAi.getState().startInterview();
}

/** Opens the Copilot with the start of a LinkedIn link ready to finish. Nothing is read until the user sends it. */
export function startLinkedInImport() {
  useUi.getState().set({ inspectorOpen: true, inspectorTab: 'copilot' });
  useAi.getState().setMode('chat');
  useAi.getState().setDraft('https://www.linkedin.com/in/');
}
