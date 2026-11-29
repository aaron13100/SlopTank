// SlopTank modification notice: added or changed by SlopTank on 2026-08-03, 2026-09-08, 2026-09-09, 2026-11-29.
import React, { type FunctionComponent, type ReactNode, useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { ApiClient, ConnectResponse } from 'jellyfin-apiclient';

import { ConnectionState, ServerConnections } from 'lib/jellyfin-apiclient';
import { getBootstrapCurrentUser } from 'utils/bootstrapCurrentUser';
import { runStartupStep } from 'utils/startupStep';

import ConnectionErrorPage from './ConnectionErrorPage';
import Loading from './loading/LoadingComponent';
import StartupFailure from './StartupFailure';

enum AccessLevel {
    /** Requires a user with administrator access */
    Admin = 'admin',
    /** No access restrictions */
    Public = 'public',
    /** Requires a valid user session */
    User = 'user',
    /** Requires the startup wizard to NOT be completed */
    Wizard = 'wizard'
};

type AccessLevelValue = `${AccessLevel}`;

enum BounceRoutes {
    Home = '/web/home',
    Login = '/web/login',
    SelectServer = '/web/selectserver',
    StartWizard = '/web/wizard/start'
}

type ConnectionRequiredProps = {
    level?: AccessLevelValue
    children?: ReactNode
};

const CONNECTION_ERROR_STATES = [
    ConnectionState.ServerMismatch,
    ConnectionState.ServerUpdateNeeded,
    ConnectionState.Unavailable
];

const getPublicSystemInfo = (
    apiClient: ApiClient,
    connectionResponse?: ConnectResponse | null
) => {
    if (connectionResponse?.SystemInfo) {
        return connectionResponse.SystemInfo;
    }

    return apiClient.getPublicSystemInfo();
};

type ConnectionLocation = Pick<Location, 'pathname' | 'search'>;

type ConnectionOutcome =
    | { kind: 'ready', apiClient?: ApiClient }
    | { kind: 'redirect', path: string, apiClient?: ApiClient }
    | { kind: 'connection-error', response: ConnectResponse };

type ConnectionCheck =
    | { kind: 'checking' }
    | { kind: 'finished', level: AccessLevelValue, outcome: Exclude<ConnectionOutcome, { kind: 'redirect' }> }
    | { kind: 'failed', level: AccessLevelValue, error: unknown };

function bounce(connection: ConnectResponse, { pathname, search }: ConnectionLocation): ConnectionOutcome {
    if (CONNECTION_ERROR_STATES.includes(connection.State)) {
        return { kind: 'connection-error', response: connection };
    }

    switch (connection.State) {
        case ConnectionState.SignedIn:
            return { kind: 'redirect', path: BounceRoutes.Home };
        case ConnectionState.ServerSignIn: {
            if (pathname === BounceRoutes.Login) return { kind: 'ready' };
            const url = encodeURIComponent(pathname + search);
            return { kind: 'redirect', path: `${BounceRoutes.Login}?serverid=${connection.ApiClient.serverId()}&url=${url}` };
        }
        case ConnectionState.ServerSelection:
            return pathname === BounceRoutes.SelectServer ?
                { kind: 'ready' } : { kind: 'redirect', path: BounceRoutes.SelectServer };
        default:
            throw new TypeError(`Unexpected connection state: ${connection.State}`);
    }
}

async function checkWizardAccess(client: ApiClient | undefined, connection: ConnectResponse | null): Promise<ConnectionOutcome> {
    if (!client) throw new TypeError('No ApiClient available');
    const systemInfo = await getPublicSystemInfo(client, connection);
    return systemInfo?.StartupWizardCompleted ?
        { kind: 'redirect', path: BounceRoutes.Home } : { kind: 'ready', apiClient: client };
}

async function checkConnection(level: AccessLevelValue, location: ConnectionLocation): Promise<ConnectionOutcome> {
    const initialClient = ServerConnections.currentApiClient();
    const connection = ServerConnections.firstConnection ? null : await ServerConnections.connect();
    ServerConnections.firstConnection = true;

    if (connection && CONNECTION_ERROR_STATES.includes(connection.State)) {
        return { kind: 'connection-error', response: connection };
    }

    const client = connection?.ApiClient || ServerConnections.currentApiClient();
    if (level === AccessLevel.Wizard) {
        return checkWizardAccess(client, connection);
    }

    if (connection && connection.State !== ConnectionState.SignedIn && !initialClient?.isLoggedIn()) {
        if (connection.State === ConnectionState.ServerSignIn &&
            !(await getPublicSystemInfo(connection.ApiClient, connection))?.StartupWizardCompleted) {
            return { kind: 'redirect', path: BounceRoutes.StartWizard, apiClient: connection.ApiClient };
        }
        return bounce(connection, location);
    }

    if ((level === AccessLevel.Admin || level === AccessLevel.User) && !client?.isLoggedIn()) {
        return bounce(await ServerConnections.connect(), location);
    }

    if (level === AccessLevel.Admin && client) {
        const user = await getBootstrapCurrentUser(client);
        if (!user?.Policy?.IsAdministrator) {
            return bounce(await ServerConnections.connect(), location);
        }
    }

    return { kind: 'ready' };
}

/**
 * Establish a server connection and check the route's required access.
 * A failed connection stays on a retryable screen.
 */
const ConnectionRequired: FunctionComponent<ConnectionRequiredProps> = ({
    level = 'user',
    children
}) => {
    const navigate = useNavigate();
    const { pathname, search } = useLocation();
    const [check, setCheck] = useState<ConnectionCheck>({ kind: 'checking' });

    useEffect(() => {
        let active = true;
        runStartupStep('connect', () => checkConnection(level, { pathname, search }), 45_000)
            .then(outcome => {
                if (!active) return;
                if (outcome.kind !== 'connection-error' && outcome.apiClient) {
                    ServerConnections.setLocalApiClient(outcome.apiClient);
                }
                if (outcome.kind === 'redirect') {
                    navigate(outcome.path);
                    return;
                }
                setCheck({ kind: 'finished', level, outcome });
            })
            .catch(error => {
                if (active) setCheck({ kind: 'failed', level, error });
            });

        return () => { active = false; };
    }, [level, pathname, search, navigate]);

    if (check.kind === 'checking' || check.level !== level) return <Loading />;
    if (check.kind === 'failed') return <StartupFailure step='connect' error={check.error} />;
    if (check.outcome.kind === 'connection-error') {
        const { State, Error: error } = check.outcome.response;
        return <ConnectionErrorPage state={State} error={error} />;
    }

    return React.createElement(React.Fragment, null, children ?? <Outlet />);
};

export default ConnectionRequired;
