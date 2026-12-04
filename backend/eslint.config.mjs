// ESLint 9 flat config (F-23). Replaces the legacy .eslintrc.json, whose
// plugins were never installed (so `npm run lint` could not run at all).
// Same intent as before: TypeScript recommended rules, promise-safety rules as
// errors (type-aware), unused vars as errors (allow a leading underscore).
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'dist-worker/**', 'dist-jobs/**', 'src/generated/**', 'node_modules/**', '.wrangler/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    // tsconfig excludes tests, so type-aware rules apply to application code only.
    ignores: ['src/__tests__/**'],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: { arguments: false } }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // Intentional "best effort" catches (DNS tuning, optional logging).
      'no-empty': ['error', { allowEmptyCatch: true }],
      // `declare global { namespace Express { ... } }` is the standard augmentation.
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
    },
  },
  {
    // Tests: CommonJS requires are used deliberately for module isolation, and
    // mocks use `any`. Unused-vars keeps the same underscore convention.
    files: ['src/__tests__/**/*.ts'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-console': 'off',
    },
  }
);
