import type { AnyAbility } from "@casl/ability";
import type { LifetimeScope } from "@decohere/crucible";
import type { HttpRequest } from "../routing/http.types.js";
import { ForbiddenError } from "../routing/http.types.js";
import type { IAuthorizationService, Principal } from "./auth.types.js";
import type { SessionAuthStrategy } from "./session-auth.strategy.js";
import type { TokenService } from "./token-service.js";

export type AbilityFactory = (principal: Principal) => AnyAbility;

/**
 * IAuthorizationService implementation backed by CASL.
 *
 * Register it under AuthorizationServiceToken:
 * ```ts
 * builder.withServices((c) =>
 *   c.registerSingleton(AuthorizationServiceToken, new CaslAuthorizationService((principal) => {
 *     const { can, build } = new AbilityBuilder(createMongoAbility);
 *     if (principal.roles?.includes("admin")) can("manage", "all");
 *     else can("read", "Post");
 *     return build();
 *   }))
 * );
 * ```
 */
export class CaslAuthorizationService implements IAuthorizationService {
	private readonly factory: AbilityFactory;
	private readonly tokenService?: TokenService;
	private readonly sessionStrategy?: SessionAuthStrategy;

	public constructor(
		factory: AbilityFactory,
		tokenService?: TokenService,
		sessionStrategy?: SessionAuthStrategy,
	) {
		this.factory = factory;
		this.tokenService = tokenService;
		this.sessionStrategy = sessionStrategy;
	}

	public async authorizeRequest(
		request: HttpRequest,
		action: string,
		subject: string,
		scope?: LifetimeScope,
	): Promise<Principal> {
		const principal = await this.authenticateRequest(request, scope);
		await this.authorize(principal, action, subject);
		return principal;
	}

	public async authenticateRequest(
		request: HttpRequest,
		scope?: LifetimeScope,
	): Promise<Principal> {
		if (request.headers.authorization != null && this.tokenService != null) {
			return this.tokenService.verifyRequest(request);
		}
		if (this.sessionStrategy != null) {
			if (scope == null) {
				throw new Error(
					"Session authentication requires a request LifetimeScope to resolve SessionStore.",
				);
			}
			return this.sessionStrategy.verifyRequest(request, scope);
		}
		if (this.tokenService != null) {
			return this.tokenService.verifyRequest(request);
		}
		throw new Error(
			"CaslAuthorizationService requires a TokenService or SessionAuthStrategy to authenticate requests. Register it via .use(auth()).",
		);
	}

	public async authorize(
		principal: Principal,
		action: string,
		subject: string,
	): Promise<void> {
		const ability = this.factory(principal);
		if (ability.cannot(action, subject)) {
			throw new ForbiddenError(`Cannot perform "${action}" on "${subject}"`);
		}
	}
}
