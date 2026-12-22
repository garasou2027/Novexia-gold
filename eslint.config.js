import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', '.playwright-out/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
