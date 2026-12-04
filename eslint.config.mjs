import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Flat config: ESLint recommended (JS) + typescript-eslint recommended (TS).
// No type-aware rules yet — those need a typed project setup (see QA-03).
export default tseslint.config(
  {
    ignores: ['node_modules/', 'dist/', 'build/', '.next/', 'coverage/'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
