import eslint from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';

const recordWrites = {
  group: ['**/mutations.*'],
  importNames: ['submitSubjectInterestForm', 'removeSubjectInterest'],
  message: 'Use api/record.ts to preserve and verify existing fields.'
};
const commandImports = { group: ['**/commands/**'], message: 'Keep command registration and orchestration in the CLI layer.' };
const apiImports = [
  commandImports,
  { group: ['**/auth/**', '**/storage/**', '@steipete/sweet-cookie'], message: 'Pass session data explicitly from the command.' },
  { group: ['**/ui/**'], message: 'Return data and warnings; render them in the command.' },
  { group: ['node:process', 'process'], importNames: ['stdout', 'stderr'] }
];

export default defineConfig([
  globalIgnores(['dist/', 'node_modules/']),
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error'
    }
  },
  {
    files: ['src/**/*.ts'],
    extends: [eslint.configs.recommended, tseslint.configs['flat/recommended']]
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/__tests__/**', 'src/api/http/client.ts', 'src/api/mutations.ts'],
    rules: {
      'no-restricted-globals': ['error', {
        globals: [{ name: 'fetch', message: 'Use the API read client or api/mutations.ts.' }],
        checkGlobalObject: true
      }]
    }
  },
  {
    files: ['src/api/**/*.ts'],
    rules: {
      'no-console': 'error',
      'no-restricted-properties': ['error',
        { object: 'process', property: 'stdout' },
        { object: 'process', property: 'stderr' }
      ],
      'no-restricted-imports': ['error', { patterns: [...apiImports, recordWrites] }]
    }
  },
  {
    files: ['src/api/record.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: apiImports }] }
  },
  {
    files: ['src/{auth,storage,ui,utils}/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [commandImports, recordWrites] }] }
  },
  {
    files: ['src/commands/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [recordWrites] }] }
  },
  {
    files: ['scripts/**/*.mjs', 'eslint.config.js'],
    extends: [eslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node
    }
  }
]);
