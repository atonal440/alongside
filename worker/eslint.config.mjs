import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';

export default [
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        project: './tsconfig.json',
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      // Catch likely bugs
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-non-null-assertion': 'warn',

      // Good style
      '@typescript-eslint/consistent-type-imports': 'warn',
      'eqeqeq': ['error', 'always'],
      'no-console': 'warn',
    },
  },
  {
    files: ['src/workspace/**/*.ts'],
    ignores: [
      'src/workspace/sqlDriver.ts',
      'src/workspace/db.ts',
      'src/workspace/tables.ts',
      'src/workspace/syncStore.ts',
      'src/workspace/dutyScheduler.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.property.name=/^(exec|first)$/][callee.object.name='driver']",
          message: 'Use db.ts (queryRows/queryFirst/queryOne/queryExists) or tables.ts codecs instead of raw driver.exec/first.',
        },
        {
          selector: "CallExpression[callee.property.name=/^(exec|first)$/][callee.object.property.name='driver']",
          message: 'Use db.ts (queryRows/queryFirst/queryOne/queryExists) or tables.ts codecs instead of raw driver.exec/first.',
        },
      ],
    },
  },
];
