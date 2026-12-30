import { expectError, expectType } from 'tsd';
import { cleanupApp, createIsland, hasApp } from '@askrjs/askr/client';

const component = () => null;

expectType<void>(createIsland({ root: '#app', component }));
expectType<void>(cleanupApp(document.body));
expectType<boolean>(hasApp('#app'));
expectError(createIsland({ root: '#app', component, hydrate: false }));
expectError(createIsland({ root: '#app', component, routes: [] }));
