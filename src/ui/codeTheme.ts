import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

/** The editor lives below the surface: deep water, with light only on what matters. */
const base = EditorView.theme(
  {
    '&': { color: '#dbe9e3', backgroundColor: 'transparent' },
    '.cm-content': { caretColor: '#8cf2d2', fontFamily: 'var(--mono)' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#8cf2d2' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#1f4447' },
    '.cm-gutters': { backgroundColor: 'transparent', color: '#55777a', border: 'none' },
    '.cm-activeLine': { backgroundColor: 'rgba(140, 242, 210, 0.05)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#8cf2d2' },
    '.cm-foldPlaceholder': { backgroundColor: '#1e3538', border: 'none', color: '#9fc0b8' },
  },
  { dark: true },
);

const colours = HighlightStyle.define([
  { tag: [t.comment, t.meta], color: '#6f9490', fontStyle: 'italic' },
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: '#8cf2d2' },
  { tag: [t.string, t.attributeValue], color: '#e6c9a0' },
  { tag: [t.number, t.bool, t.null], color: '#f0a37c' },
  { tag: [t.function(t.variableName), t.tagName], color: '#a9d8f0' },
  { tag: [t.propertyName, t.attributeName], color: '#bfe3d6' },
  { tag: [t.punctuation, t.operator], color: '#8fb0ab' },
]);

export const deepTheme = [base, syntaxHighlighting(colours)];
