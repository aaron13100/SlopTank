// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
import { QueryClientProvider } from '@tanstack/react-query';
import { ReactQueryDevtools } from '@tanstack/react-query-devtools';
import React, { type PropsWithChildren, useEffect } from 'react';

import StartupFailure from 'components/StartupFailure';

import { ApiProvider } from 'hooks/useApi';
import { UserSettingsProvider } from 'hooks/useUserSettings';
import { WebConfigProvider } from 'hooks/useWebConfig';
import browser from 'scripts/browser';
import { queryClient } from 'utils/query/queryClient';

import RootAppRouter from 'RootAppRouter';

const useReactQueryDevtools = window.Proxy // '@tanstack/query-devtools' requires 'Proxy', which cannot be polyfilled for legacy browsers
    && !browser.tv; // Don't use devtools on the TV as the navigation is weird

class RootErrorBoundary extends React.Component<PropsWithChildren, { failure?: { error: unknown } }> {
    state: { failure?: { error: unknown } } = {};

    static getDerivedStateFromError(error: unknown) {
        return { failure: { error } };
    }

    render() {
        return this.state.failure ?
            <StartupFailure step='renderApp' error={this.state.failure.error} /> :
            this.props.children;
    }
}

const AppProviders = () => (
    <QueryClientProvider client={queryClient}>
        <ApiProvider>
            <UserSettingsProvider>
                <WebConfigProvider>
                    <RootAppRouter />
                </WebConfigProvider>
            </UserSettingsProvider>
        </ApiProvider>
        {useReactQueryDevtools && (
            <ReactQueryDevtools initialIsOpen={false} />
        )}
    </QueryClientProvider>
);

export default function RootApp({ onMounted }: Readonly<{ onMounted?: () => void }>) {
    useEffect(() => {
        onMounted?.();
    }, [ onMounted ]);

    return (
        <RootErrorBoundary>
            <AppProviders />
        </RootErrorBoundary>
    );
}
