// SlopTank modification notice: added or changed by SlopTank on 2026-07-31, 2026-08-03, 2026-08-29, 2026-09-08, 2026-09-09, 2026-10-13, 2026-11-03, 2026-11-05, 2026-11-15.
import DOMPurify from 'dompurify';
import markdownIt from 'markdown-it';

import { AppFeature } from 'constants/appFeature';
import { ServerConnections } from 'lib/jellyfin-apiclient';

import { appHost } from '../../../components/apphost';
import appSettings from '../../../scripts/settings/appSettings';
import dom from '../../../utils/dom';
import loading from '../../../components/loading/loading';
import layoutManager from '../../../components/layoutManager';
import libraryMenu from '../../../scripts/libraryMenu';
import browser from '../../../scripts/browser';
import globalize from '../../../lib/globalize';
import '../../../components/cardbuilder/card.scss';
import '../../../elements/emby-checkbox/emby-checkbox';
import Dashboard from '../../../utils/dashboard';
import toast from '../../../components/toast/toast';
import dialogHelper from '../../../components/dialogHelper/dialogHelper';
import baseAlert from '../../../components/alert';
import { getDefaultBackgroundClass } from '../../../components/cardbuilder/cardBuilderUtils';

import './login.scss';
import { handleBrandingFetchFailure, handlePublicUserFetchFailure } from './loginBootstrapFailure';
import { loadDynamicModule } from 'utils/dynamicImport';
import { getBrandingOptionsQuery } from 'utils/query/brandingOptions';
import { queryClient } from 'utils/query/queryClient';
import { toApi } from 'utils/jellyfin-apiclient/compat';
import { ajax } from '../../../utils/fetch';
import { getExternalLoginProviders } from 'utils/jellyfin-apiclient/externalLogin';

const enableFocusTransform = !browser.slow && !browser.edge;

function authenticateUserByName(page, apiClient, url, username, password) {
    loading.show();
    apiClient.authenticateUserByName(username, password).then(function (result) {
        const user = result.User;
        loading.hide();

        onLoginSuccessful(user.Id, result.AccessToken, apiClient, url);
    }, function (response) {
        page.querySelector('#txtManualPassword').value = '';
        loading.hide();

        const status = response?.status;
        const UnauthorizedOrForbidden = [401, 403];
        if (UnauthorizedOrForbidden.includes(status)) {
            const messageKey = status === 401 ? 'MessageInvalidUser' : 'MessageUnauthorizedUser';
            toast(globalize.translate(messageKey));
        } else {
            let statusDetail = 'No HTTP status was returned';
            if (status) {
                const statusText = response.statusText ? ` ${response.statusText}` : '';
                statusDetail = `HTTP ${status}${statusText}`;
            } else if (response instanceof Error) {
                statusDetail = `${response.name}: ${response.message}`;
            }
            console.error('[LoginPage] authentication failed', response);
            Dashboard.alert({
                message: `${globalize.translate('MessageUnableToConnectToServer')} (${statusDetail})`,
                title: globalize.translate('HeaderConnectionFailure')
            });
        }
    });
}

function authenticateQuickConnect(apiClient, targetUrl) {
    const url = apiClient.getUrl('/QuickConnect/Initiate');
    apiClient.ajax({ type: 'POST', url }, true).then(res => res.json()).then(function (json) {
        if (!json.Secret || !json.Code) {
            console.error('Malformed quick connect response', json);
            return false;
        }

        baseAlert({
            dialogOptions: {
                id: 'quickConnectAlert'
            },
            title: globalize.translate('QuickConnect'),
            text: globalize.translate('QuickConnectAuthorizeCode', json.Code)
        });

        const connectUrl = apiClient.getUrl('/QuickConnect/Connect?Secret=' + json.Secret);

        const interval = setInterval(function() {
            apiClient.getJSON(connectUrl).then(async function(data) {
                if (!data.Authenticated) {
                    return;
                }

                clearInterval(interval);

                // Close the QuickConnect dialog
                const dlg = document.getElementById('quickConnectAlert');
                if (dlg) {
                    dialogHelper.close(dlg);
                }

                const result = await apiClient.quickConnect(data.Secret);
                onLoginSuccessful(result.User.Id, result.AccessToken, apiClient, targetUrl);
            }, function (e) {
                clearInterval(interval);

                // Close the QuickConnect dialog
                const dlg = document.getElementById('quickConnectAlert');
                if (dlg) {
                    dialogHelper.close(dlg);
                }

                Dashboard.alert({
                    message: globalize.translate('QuickConnectDeactivated'),
                    title: globalize.translate('HeaderError')
                });

                console.error('Unable to login with quick connect', e);
            });
        }, 5000, connectUrl);

        return true;
    }, function(e) {
        Dashboard.alert({
            message: globalize.translate('QuickConnectNotActive'),
            title: globalize.translate('HeaderError')
        });

        console.error('Quick connect error: ', e);
        return false;
    });
}

function onLoginSuccessful(id, accessToken, apiClient, url) {
    Dashboard.onServerChanged(id, accessToken, apiClient);
    Dashboard.navigate(url || 'home');
}

function showManualForm(context, showCancel, focusPassword) {
    context.querySelector('.chkRememberLogin').checked = appSettings.enableAutoLogin();
    context.querySelector('.manualLoginForm').classList.remove('hide');
    context.querySelector('.visualLoginForm').classList.add('hide');
    context.querySelector('.btnManual').classList.add('hide');

    if (focusPassword) {
        context.querySelector('#txtManualPassword').focus();
    } else {
        context.querySelector('#txtManualName').focus();
    }

    if (showCancel) {
        context.querySelector('.btnCancel').classList.remove('hide');
    } else {
        context.querySelector('.btnCancel').classList.add('hide');
    }
}

function loadUserList(context, apiClient, users) {
    let html = '';

    for (const user of users) {
        // TODO move card creation code to Card component
        let cssClass = 'card squareCard scalableCard squareCard-scalable';

        if (layoutManager.tv) {
            cssClass += ' show-focus';

            if (enableFocusTransform) {
                cssClass += ' show-animation';
            }
        }

        const cardBoxCssClass = 'cardBox cardBox-bottompadded';
        html += '<button type="button" class="' + cssClass + '">';
        html += '<div class="' + cardBoxCssClass + '">';
        html += '<div class="cardScalable">';
        html += '<div class="cardPadder cardPadder-square"></div>';
        html += `<div class="cardContent" data-haspw="${user.HasPassword}" data-username="${user.Name}" data-userid="${user.Id}">`;
        let imgUrl;

        if (user.PrimaryImageTag) {
            imgUrl = apiClient.getUserImageUrl(user.Id, {
                width: 300,
                tag: user.PrimaryImageTag,
                type: 'Primary'
            });

            html += '<div class="cardImageContainer coveredImage" style="background-image:url(\'' + imgUrl + "');\"></div>";
        } else {
            html += `<div class="cardImage flex align-items-center justify-content-center ${getDefaultBackgroundClass()}">`;
            html += '<span class="material-icons cardImageIcon person" aria-hidden="true"></span>';
            html += '</div>';
        }

        html += '</div>';
        html += '</div>';
        html += '<div class="cardFooter visualCardBox-cardFooter">';
        html += '<div class="cardText singleCardText cardTextCentered">' + user.Name + '</div>';
        html += '</div>';
        html += '</div>';
        html += '</button>';
    }

    context.querySelector('#divUsers').innerHTML = html;
}

export default function (view, params) {
    function getApiClient() {
        const serverId = params.serverid;

        if (serverId) {
            return ServerConnections.getOrCreateApiClient(serverId);
        }

        return ApiClient;
    }

    function getTargetUrl() {
        if (params.url) {
            try {
                return decodeURIComponent(params.url);
            } catch (err) {
                console.warn('[LoginPage] unable to decode url param', params.url, err);
            }
        }

        return '/web/home';
    }

    function showExternalLoginError(detail) {
        const target = view.querySelector('.externalLoginError');
        target.textContent = detail;
        target.classList.remove('hide');
    }

    async function finishExternalLogin(apiClient) {
        const serverUrl = apiClient.serverAddress();
        if (new URL(serverUrl).origin !== window.location.origin) {
            showExternalLoginError('External sign-in returned to a different server origin (EXTERNAL_COOKIE_ORIGIN_MISMATCH).');
            return;
        }

        try {
            // Bare, same-origin transport: the HttpOnly cookie is the only
            // credential, and the real server checks it on every request.
            const user = await ajax({
                type: 'GET',
                url: apiClient.getUrl('/Users/Me'),
                dataType: 'json'
            });
            if (!user?.Id) {
                showExternalLoginError('External sign-in returned no local user (EXTERNAL_COOKIE_USER_MISSING).');
                return;
            }

            await ServerConnections.completeExternalCookieLogin(apiClient, user);
            Dashboard.onServerChanged(user.Id, null, apiClient);
            Dashboard.navigate(getTargetUrl());
        } catch (error) {
            const detail = error?.status ? `HTTP ${error.status}` : error?.code || error?.message || 'NO_RESPONSE';
            showExternalLoginError(`External sign-in could not establish a local session (${detail}).`);
            console.error('[LoginPage] external cookie session refused', error);
        } finally {
            loading.hide();
        }
    }

    async function loadExternalProviders(apiClient) {
        const target = view.querySelector('.externalLoginProviders');
        target.replaceChildren();
        target.classList.add('hide');

        try {
            const providers = await getExternalLoginProviders(apiClient);
            for (const provider of providers) {
                const button = document.createElement('button');
                button.setAttribute('is', 'emby-button');
                button.type = 'button';
                button.className = 'raised block externalLoginButton';
                button.textContent = `${globalize.translate('ButtonSignIn')}: ${provider.displayName}`;
                button.addEventListener('click', () => {
                    const beginUrl = apiClient.getUrl(`/Auth/External/Begin/${encodeURIComponent(provider.id)}`, {
                        appName: appHost.appName(),
                        appVersion: appHost.appVersion(),
                        deviceId: appHost.deviceId(),
                        deviceName: appHost.deviceName()
                    });
                    window.location.assign(beginUrl);
                });
                target.appendChild(button);
            }

            if (providers.length) {
                target.classList.remove('hide');
            }
        } catch (error) {
            if (error?.status === 404) {
                return;
            }
            const detail = error?.status ? `HTTP ${error.status}` : error?.code || error?.message || 'NO_RESPONSE';
            showExternalLoginError(`External sign-in providers could not be loaded (${detail}).`);
            console.error('[LoginPage] external provider discovery failed', error);
        }
    }

    function showVisualForm() {
        view.querySelector('.visualLoginForm').classList.remove('hide');
        view.querySelector('.manualLoginForm').classList.add('hide');
        view.querySelector('.btnManual').classList.remove('hide');

        loadDynamicModule(() => import('../../../components/autoFocuser'),
            '../../../components/autoFocuser').then(({ default: autoFocuser }) => {
            if (!view.querySelector('.visualLoginForm').classList.contains('hide')) {
                autoFocuser.autoFocus(view);
            }
        });
    }

    view.querySelector('#divUsers').addEventListener('click', function (e) {
        const card = dom.parentWithClass(e.target, 'card');
        const cardContent = card ? card.querySelector('.cardContent') : null;

        if (cardContent) {
            const context = view;
            const id = cardContent.getAttribute('data-userid');
            const name = cardContent.getAttribute('data-username');
            const haspw = cardContent.getAttribute('data-haspw');

            if (id === 'manual') {
                context.querySelector('#txtManualName').value = '';
                showManualForm(context, true);
            } else if (haspw == 'false') {
                authenticateUserByName(context, getApiClient(), getTargetUrl(), name, '');
            } else {
                context.querySelector('#txtManualName').value = name;
                context.querySelector('#txtManualPassword').value = '';
                showManualForm(context, true, true);
            }
        }
    });
    const manualLoginForm = view.querySelector('.manualLoginForm');
    const passwordInput = view.querySelector('#txtManualPassword');
    const passwordToggle = view.querySelector('#btnTogglePassword');
    passwordToggle.addEventListener('click', () => {
        const showPassword = passwordInput.type === 'password';
        passwordInput.type = showPassword ? 'text' : 'password';
        passwordToggle.setAttribute('aria-pressed', String(showPassword));
        passwordToggle.textContent = globalize.translate(showPassword ? 'HidePassword' : 'ShowPassword');
    });
    function submitManualLogin(e) {
        e.preventDefault();
        if (!manualLoginForm.checkValidity()) {
            manualLoginForm.reportValidity?.();
            return;
        }

        appSettings.enableAutoLogin(view.querySelector('.chkRememberLogin').checked);
        authenticateUserByName(view, getApiClient(), getTargetUrl(), view.querySelector('#txtManualName').value, view.querySelector('#txtManualPassword').value);
    }
    manualLoginForm.addEventListener('submit', submitManualLogin);
    const manualLoginButton = manualLoginForm.querySelector('.button-submit');
    // Customized built-in buttons have occasionally accepted the click
    // without dispatching their native form submit. Handle the visible user
    // action directly; preventDefault above keeps a working browser default
    // from authenticating twice. The form listener remains for Enter/submit.
    manualLoginButton.addEventListener('click', submitManualLogin);
    manualLoginButton.disabled = false;
    view.querySelector('.btnForgotPassword').addEventListener('click', function () {
        Dashboard.navigate('forgotpassword');
    });
    view.querySelector('.btnCancel').addEventListener('click', showVisualForm);
    view.querySelector('.btnQuick').addEventListener('click', function () {
        authenticateQuickConnect(getApiClient(), getTargetUrl());
        return false;
    });
    view.querySelector('.btnManual').addEventListener('click', function () {
        view.querySelector('#txtManualName').value = '';
        showManualForm(view, true);
    });
    view.querySelector('.btnSelectServer').addEventListener('click', function () {
        Dashboard.selectServer();
    });

    view.addEventListener('viewshow', function () {
        loading.show();
        libraryMenu.setTransparentMenu(true);

        if (!appHost.supports(AppFeature.MultiServer)) {
            view.querySelector('.btnSelectServer').classList.add('hide');
        }

        const apiClient = getApiClient();

        if (params.extAuthError) {
            showExternalLoginError(`External sign-in was refused (${params.extAuthError}). Use local sign-in or ask an administrator to check the provider.`);
        }
        if (params.extAuthResult) {
            void finishExternalLogin(apiClient);
            return;
        }

        void loadExternalProviders(apiClient);

        apiClient.getQuickConnect('Enabled')
            .then(enabled => {
                if (enabled === true) {
                    view.querySelector('.btnQuick').classList.remove('hide');
                }
            })
            .catch(() => {
                console.debug('Failed to get QuickConnect status');
            });

        apiClient.getPublicUsers().then(function (users) {
            loadUserList(view, apiClient, users);
            loading.hide();
            if (!manualLoginForm.classList.contains('hide')) {
                return;
            }

            if (users.length) {
                showVisualForm();
            } else {
                view.querySelector('#txtManualName').value = '';
                showManualForm(view, false, false);
            }
        }, function (failure) {
            handlePublicUserFetchFailure(failure, {
                hideLoading: () => loading.hide(),
                log: (message, cause) => console.error(message, cause),
                showManualForm: () => {
                    if (manualLoginForm.classList.contains('hide')) {
                        view.querySelector('#txtManualName').value = '';
                        showManualForm(view, false, false);
                    }
                },
                showToast: message => toast(message),
                unableToConnectMessage: globalize.translate('MessageUnableToConnectToServer')
            });
        });
        queryClient.fetchQuery(getBrandingOptionsQuery(toApi(apiClient))).then(function (options) {
            const loginDisclaimer = view.querySelector('.loginDisclaimer');

            // eslint-disable-next-line sonarjs/disabled-auto-escaping
            loginDisclaimer.innerHTML = DOMPurify.sanitize(markdownIt({ html: true }).render(options.LoginDisclaimer || ''));

            for (const elem of loginDisclaimer.querySelectorAll('a')) {
                elem.rel = 'noopener noreferrer';
                elem.target = '_blank';
                elem.classList.add('button-link');
                elem.setAttribute('is', 'emby-linkbutton');

                if (layoutManager.tv) {
                    // Disable links navigation on TV
                    elem.tabIndex = -1;
                }
            }
        }, function (failure) {
            handleBrandingFetchFailure(
                failure,
                (message, cause) => console.error(message, cause)
            );
        });
    });
    view.addEventListener('viewhide', function () {
        libraryMenu.setTransparentMenu(false);
    });
}
