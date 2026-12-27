// Loads Monaco from our own bundle; @monaco-editor/react would otherwise fetch it from a CDN.
// Import this file in the browser only (Monaco needs `window`), see YamlEditor.tsx.
import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/editor';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/yaml/register';

window.MonacoEnvironment = {
  getWorker: () => new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url)),
};
loader.config({ monaco });

export default Editor;
