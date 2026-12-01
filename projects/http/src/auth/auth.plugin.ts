import type { BuilderPlugin } from "@decohere/core/hosting";
import type { ContainerBuilder } from "@decohere/crucible";
import { AuthorizationServiceToken, TokenServiceToken } from "../const.js";
import { defineAbilitiesFor } from "./ability.js";
import { AuthConfig } from "./auth.config.js";
import type { PrincipalMapper, TokenServiceConfig } from "./auth.types.js";
import { assertDevStaticAllowed, assertNonEmptyAudience } from "./auth.types.js";
import type { AbilityFactory } from "./casl-authorization.service.js";
import { CaslAuthorizationService } from "./casl-authorization.service.js";
import { type SessionAuthOptions, SessionAuthStrategy } from "./session-auth.strategy.js";
import { TokenService } from "./token-service.js";

export type AuthOptions = {
	/**
	 * Override the default JWT payload → Principal mapping.
	 * Use this when your IdP stores roles or scopes in non-standard claims.
	 *
	 * @example Keycloak realm roles:
	 * ```ts
	 * auth(factory, {
	 *   principalMapper: (p) => ({
	 *     sub: p.sub as string,
	 *     scopes: (p.realm_access as any)?.roles?.map((r: string) => `manage:${r}`) ?? [],
	 *   }),
	 * });
	 * ```
	 */
	principalMapper?: PrincipalMapper;
	/**
	 * Server-side session cookie authentication, standalone or alongside JWTs.
	 *
	 * @example
	 * ```ts
	 * builder.use(auth(abilities, { session: { cookie: "session", store: SessionStoreToken } }));
	 * ```
	 */
	session?: SessionAuthOptions;
};

/**
 * Configure authentication (JWT from the `auth` config section, server-side session cookies, or
 * both) and wire up a CASL authorization service.
 *
 * By default, `defineAbilitiesFor` grants `manage`/`all` for the `admin` role and maps
 * `principal.scopes` of the form `"action:Subject"` to CASL rules. Pass a custom `abilityFactory`
 * to override that behaviour.
 *
 * Requires `config(...)` on the builder.
 *
 * @example Default (scope-based, no boilerplate):
 * ```ts
 * builder.use(config(YamlDataSource)).use(auth());
 * ```
 *
 * @example Session cookies:
 * ```ts
 * builder.use(auth(abilities, { session: { cookie: "session", store: SessionStoreToken } }));
 * ```
 */
export function auth(
	abilityFactory: AbilityFactory = defineAbilitiesFor,
	options?: AuthOptions,
): BuilderPlugin {
	return (builder) => {
		builder.registerPreBuildStep(async (configService, containerBuilder: ContainerBuilder) => {
			const authConfig = await configService.get(AuthConfig);
			const tokenConfig = toTokenServiceConfig(authConfig);
			const tokenService =
				tokenConfig != null
					? new TokenService(tokenConfig, options?.principalMapper)
					: undefined;
			if (tokenService != null) {
				containerBuilder.registerSingleton(TokenServiceToken, tokenService);
			}

			const sessionStrategy =
				options?.session != null
					? new SessionAuthStrategy({
							...options.session,
							cookie: options.session.cookie ?? authConfig.session?.cookie ?? "session",
							origins: [
								...(authConfig.session?.origins ?? []),
								...(options.session.origins ?? []),
							],
						})
					: undefined;

			if (tokenService == null && sessionStrategy == null) {
				throw new Error(
					"AuthConfig must specify one of: discoveryUrl, jwksUrl, publicKey, secret, or devStatic (or pass auth(..., { session }))",
				);
			}

			containerBuilder.registerSingleton(
				AuthorizationServiceToken,
				new CaslAuthorizationService(abilityFactory, tokenService, sessionStrategy),
			);
		});
	};
}

function toTokenServiceConfig(config: AuthConfig): TokenServiceConfig | undefined {
	// Prefer real verification strategies over devStatic so a leftover
	// development block cannot disable OIDC/JWKS in any environment.
	if (config.discoveryUrl != null) {
		assertNonEmptyAudience(config.audience);
		return { discoveryUrl: config.discoveryUrl, audience: config.audience };
	}
	if (config.jwksUrl != null) {
		assertNonEmptyAudience(config.audience);
		return { jwksUrl: config.jwksUrl, issuer: config.issuer, audience: config.audience };
	}
	if (config.publicKey != null) {
		assertNonEmptyAudience(config.audience);
		return {
			publicKey: config.publicKey,
			algorithms: config.algorithms,
			issuer: config.issuer,
			audience: config.audience,
		};
	}
	if (config.secret != null) {
		assertNonEmptyAudience(config.audience);
		return { secret: config.secret, issuer: config.issuer, audience: config.audience };
	}
	if (config.devStatic != null) {
		assertDevStaticAllowed();
		return { devStatic: config.devStatic };
	}
	return undefined;
}
