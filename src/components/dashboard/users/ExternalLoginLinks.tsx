// SlopTank modification notice: added or changed by SlopTank on 2026-11-15.
import { useMutation, useQuery } from '@tanstack/react-query';
import React, { type FormEvent, type FC, useCallback } from 'react';

import Button from 'elements/emby-button/Button';
import { useApi } from 'hooks/useApi';
import globalize from 'lib/globalize';
import { beginExternalAccountLink, ExternalLoginError, getExternalAccountLinks, getExternalLoginProviders } from 'utils/jellyfin-apiclient/externalLogin';

/** Offers explicit account linking only while viewing the signed-in user's
 * own profile. The server independently revalidates that exact local session. */
const ExternalLoginLinks: FC<{ userId: string }> = ({ userId }) => {
    const { __legacyApiClient__: client, user } = useApi();
    const ownProfile = userId === user?.Id;
    const providers = useQuery({
        queryKey: [ 'ExternalLoginProviders', client?.serverAddress() ],
        queryFn: () => getExternalLoginProviders(client!),
        enabled: ownProfile && Boolean(client)
    });
    const links = useQuery({
        queryKey: [ 'ExternalAccountLinks', client?.serverAddress(), userId ],
        queryFn: () => getExternalAccountLinks(client!),
        enabled: ownProfile && Boolean(client) && Boolean(providers.data?.length)
    });
    const { mutate, isPending: isLinkPending, error: linkError } = useMutation({
        mutationFn: (providerId: string) => beginExternalAccountLink(client!, providerId),
        onSuccess: destination => window.location.assign(destination)
    });

    const submit = useCallback((event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = event.currentTarget;
        if (form.reportValidity()) {
            const fields = new FormData(form);
            if (fields.get('linkConsent') === 'yes') mutate(String(fields.get('providerId')));
        }
    }, [ mutate ]);

    if (!ownProfile || !client || (!providers.error && !providers.data?.length)) return null;

    const canLink = Boolean(client.accessToken());
    const error = providers.error || links.error || linkError;

    return (
        <section className='readOnlyContent verticalSection' aria-labelledby='externalLoginLinksTitle'>
            <h2 id='externalLoginLinksTitle'>{globalize.translate('ExternalLoginLinks')}</h2>
            {links.isSuccess && !links.isFetching && links.data.length > 0 && (
                <p role='status'>{globalize.translate('ExternalLoginLinkConfirmed')}</p>
            )}
            {error && (
                <p role='alert'>{error.message}{error instanceof ExternalLoginError && ` ${error.hint}`}</p>
            )}
            {!canLink && <p>{globalize.translate('ExternalLoginLocalSessionRequired')}</p>}
            {canLink && Boolean(providers.data?.length) && (
                <form onSubmit={submit}>
                    <label>
                        {globalize.translate('ExternalLoginProvider')}
                        <select name='providerId' required className='emby-select'>
                            {providers.data?.map(provider => (
                                <option key={provider.id} value={provider.id}>{provider.displayName}</option>
                            ))}
                        </select>
                    </label>
                    <p>
                        <label>
                            <input type='checkbox' name='linkConsent' value='yes' required disabled={isLinkPending} />
                            {globalize.translate('ExternalLoginLinkConsent')}
                        </label>
                    </p>
                    <Button type='submit' className='raised button-submit' disabled={isLinkPending}
                        title={globalize.translate('ExternalLoginLinkAccount')} />
                </form>
            )}
        </section>
    );
};

export default ExternalLoginLinks;
