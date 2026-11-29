// SlopTank modification notice: added or changed by SlopTank on 2026-11-29.
/** Render a startup or connection failure inside the React application. */

import React, { type ReactNode, useEffect } from 'react';

import loading from 'components/loading/loading';
import { formatStartupFailure, hasStartupFailure, reportStartupFailure } from 'utils/startupFailure';

type StartupFailureProps = Readonly<{
    step: string
    error: unknown
    children?: ReactNode
}>;

/** Display the failed startup step and a reload action. */
export default function StartupFailure({ step, error, children }: StartupFailureProps) {
    const message = formatStartupFailure(step, error);
    useEffect(() => {
        loading.hide();
        // The shell already reports terminal chunk failures.
        if (!hasStartupFailure()) void reportStartupFailure(message);
    }, [ message ]);

    return (
        <section className='startupFailure' role='alert'>
            <h1>{message}</h1>
            <button type='button' onClick={() => window.location.reload()}>Retry</button>
            {children}
        </section>
    );
}
