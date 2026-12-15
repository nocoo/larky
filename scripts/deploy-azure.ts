import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

function loadEnvFile(filePath: string): void {
	if (!existsSync(filePath)) return
	const content = readFileSync(filePath, 'utf8')
	for (const rawLine of content.split(/\r?\n/)) {
		const line = rawLine.trim()
		if (!line || line.startsWith('#')) continue
		const eq = line.indexOf('=')
		if (eq <= 0) continue
		const key = line.slice(0, eq).trim()
		if (!key || process.env[key] !== undefined) continue
		let value = line.slice(eq + 1).trim()
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1)
		}
		process.env[key] = value
	}
}

loadEnvFile(resolve(process.cwd(), '.env.production'))

const COGNITIVE_SERVICES_USER_ROLE = 'a97b65f3-24c7-4388-baec-2e87135dc908'
const STORAGE_BLOB_DATA_CONTRIBUTOR_ROLE = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

interface DeployConfig {
	subscriptionId: string
	hostingTenantId: string
	resourceGroup: string
	location: string
	acrName: string
	uamiName: string
	storageAccount: string
	blobContainerName: string
	caeName: string
	appName: string
	foundryResourceId: string
	foundryHost: string
	entraClientId: string
	entraTenantId: string
	allowedOids: string
	allowedEmails: string
	npmRegistry: string
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
	const value = env[name]?.trim()
	if (!value) {
		throw new Error(`Missing required environment variable ${name} (configure in .env.production)`)
	}
	return value
}

function loadConfig(env: NodeJS.ProcessEnv): DeployConfig {
	const subscriptionId = requireEnv(env, 'LARKY_AZ_SUBSCRIPTION_ID')
	const hostingTenantId = env.LARKY_AZ_HOSTING_TENANT_ID?.trim() || ''
	return {
		subscriptionId,
		hostingTenantId,
		resourceGroup: env.LARKY_AZ_RESOURCE_GROUP?.trim() || 'larky',
		location: env.LARKY_AZ_LOCATION?.trim() || 'centralus',
		acrName: requireEnv(env, 'LARKY_AZ_ACR'),
		uamiName: env.LARKY_AZ_UAMI?.trim() || 'larky-uami',
		storageAccount: requireEnv(env, 'LARKY_AZ_STORAGE_ACCOUNT'),
		blobContainerName: env.LARKY_AZ_BLOB_CONTAINER?.trim() || 'larky-state',
		caeName: env.LARKY_AZ_CAE?.trim() || 'larky-cae',
		appName: env.LARKY_AZ_APP?.trim() || 'larky-app',
		foundryResourceId: requireEnv(env, 'LARKY_FOUNDRY_RESOURCE_ID'),
		foundryHost: requireEnv(env, 'LARKY_FOUNDRY_HOST'),
		entraClientId: requireEnv(env, 'AUTH_MICROSOFT_ENTRA_ID_ID'),
		entraTenantId: requireEnv(env, 'AUTH_MICROSOFT_ENTRA_ID_TENANT_ID'),
		allowedOids: env.LARKY_ADMIN_ALLOWED_OIDS?.trim() || '',
		allowedEmails: env.LARKY_ADMIN_ALLOWED_EMAILS?.trim() || '',
		npmRegistry: env.BUN_CONFIG_REGISTRY?.trim() || '',
	}
}

function run(
	binary: string,
	args: string[],
	options?: { capture?: boolean; input?: string },
): string {
	const capture = options?.capture ?? true
	const res = spawnSync(binary, args, {
		encoding: 'utf8',
		input: options?.input,
		stdio: [
			options?.input === undefined ? 'ignore' : 'pipe',
			capture ? 'pipe' : 'inherit',
			capture ? 'pipe' : 'inherit',
		],
		maxBuffer: 16 * 1024 * 1024,
		timeout: 30 * 60 * 1000,
	})
	if (res.error || res.status !== 0) {
		if (res.stderr) console.error(res.stderr.trim())
		throw new Error(`${binary} ${args.slice(0, 3).join(' ')} failed (exit ${res.status ?? -1})`)
	}
	return res.stdout?.trim() ?? ''
}

function azJson<T>(cfg: DeployConfig, args: string[]): T {
	const out = run('az', [
		...args,
		'--subscription',
		cfg.subscriptionId,
		'--only-show-errors',
		'--output',
		'json',
	])
	return (out ? JSON.parse(out) : undefined) as T
}

function azExists(cfg: DeployConfig, args: string[]): boolean {
	const res = spawnSync(
		'az',
		[...args, '--subscription', cfg.subscriptionId, '--only-show-errors', '--output', 'none'],
		{ encoding: 'utf8', stdio: 'ignore' },
	)
	return res.status === 0
}

function resolveContainerCli(): 'container' | 'docker' {
	const forced = process.env.LARKY_CONTAINER_CLI?.trim().toLowerCase()
	if (forced === 'container' || forced === 'docker') return forced
	const probe = spawnSync('container', ['ls'], { encoding: 'utf8', stdio: 'ignore', timeout: 5000 })
	if (probe.status === 0) return 'container'
	const dockerProbe = spawnSync('docker', ['info'], {
		encoding: 'utf8',
		stdio: 'ignore',
		timeout: 5000,
	})
	if (dockerProbe.status === 0) return 'docker'
	throw new Error(
		'Neither Apple `container` nor `docker` daemon is running. Start Apple container with `container system start`.',
	)
}

function detectHostDns(): string | null {
	const explicit = process.env.LARKY_CONTAINER_DNS?.trim()
	if (explicit) return explicit
	const out = spawnSync('sh', ['-c', "scutil --dns | awk '/nameserver\\[0\\]/{print $3; exit}'"], {
		encoding: 'utf8',
	})
	const dns = out.stdout?.trim() ?? ''
	return dns || null
}

function getGitSha(): string {
	const dirty = run('git', ['status', '--porcelain', '--untracked-files=no'])
	if (dirty && process.env.ALLOW_DIRTY !== '1') {
		throw new Error(
			'Working tree has uncommitted tracked changes. Commit first or set ALLOW_DIRTY=1.',
		)
	}
	return run('git', ['rev-parse', '--short', 'HEAD'])
}

function ensureRoleAssignment(
	cfg: DeployConfig,
	principalId: string,
	role: string,
	scope: string,
	label: string,
): void {
	const existing = azJson<Array<{ principalId: string }>>(cfg, [
		'role',
		'assignment',
		'list',
		'--scope',
		scope,
		'--role',
		role,
		'--fill-principal-name',
		'false',
	])
	if (existing.some((entry) => entry.principalId.toLowerCase() === principalId.toLowerCase())) {
		console.log(`    role ok: ${label}`)
		return
	}
	console.log(`    assigning role: ${label}`)
	azJson(cfg, [
		'role',
		'assignment',
		'create',
		'--assignee-object-id',
		principalId,
		'--assignee-principal-type',
		'ServicePrincipal',
		'--role',
		role,
		'--scope',
		scope,
	])
}

function provision(cfg: DeployConfig): void {
	console.log(`==> Provisioning Larky in RG=${cfg.resourceGroup} (${cfg.location})`)

	if (!azExists(cfg, ['group', 'show', '-n', cfg.resourceGroup])) {
		azJson(cfg, [
			'group',
			'create',
			'-n',
			cfg.resourceGroup,
			'-l',
			cfg.location,
			'--tags',
			'project=larky',
		])
	}

	if (!azExists(cfg, ['acr', 'show', '-g', cfg.resourceGroup, '-n', cfg.acrName])) {
		console.log(`==> Creating ACR ${cfg.acrName}`)
		azJson(cfg, [
			'acr',
			'create',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.acrName,
			'-l',
			cfg.location,
			'--sku',
			'Basic',
			'--admin-enabled',
			'false',
		])
	}

	if (!azExists(cfg, ['identity', 'show', '-g', cfg.resourceGroup, '-n', cfg.uamiName])) {
		console.log(`==> Creating UAMI ${cfg.uamiName}`)
		azJson(cfg, [
			'identity',
			'create',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.uamiName,
			'-l',
			cfg.location,
		])
	}

	const uami = azJson<{ id: string; clientId: string; principalId: string }>(cfg, [
		'identity',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.uamiName,
	])
	const acr = azJson<{ id: string; loginServer: string }>(cfg, [
		'acr',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.acrName,
	])

	if (
		!azExists(cfg, [
			'storage',
			'account',
			'show',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.storageAccount,
		])
	) {
		console.log(`==> Creating Entra-only Storage Account ${cfg.storageAccount}`)
		azJson(cfg, [
			'storage',
			'account',
			'create',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.storageAccount,
			'-l',
			cfg.location,
			'--sku',
			'Standard_LRS',
			'--kind',
			'StorageV2',
			'--allow-shared-key-access',
			'false',
			'--allow-blob-public-access',
			'false',
			'--min-tls-version',
			'TLS1_2',
		])
	}

	const storage = azJson<{ id: string }>(cfg, [
		'storage',
		'account',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.storageAccount,
	])

	// ARM control-plane container creation works cleanly without shared keys
	if (
		!azExists(cfg, [
			'storage',
			'container-rm',
			'show',
			'-g',
			cfg.resourceGroup,
			'--storage-account',
			cfg.storageAccount,
			'-n',
			cfg.blobContainerName,
		])
	) {
		console.log(`==> Creating private Blob container ${cfg.blobContainerName}`)
		azJson(cfg, [
			'storage',
			'container-rm',
			'create',
			'-g',
			cfg.resourceGroup,
			'--storage-account',
			cfg.storageAccount,
			'-n',
			cfg.blobContainerName,
			'--public-access',
			'off',
		])
	}

	console.log('==> Ensuring UAMI RBAC roles (AcrPull + Blob Contributor + Cognitive Services User)')
	ensureRoleAssignment(cfg, uami.principalId, 'AcrPull', acr.id, `AcrPull on ${cfg.acrName}`)
	ensureRoleAssignment(
		cfg,
		uami.principalId,
		STORAGE_BLOB_DATA_CONTRIBUTOR_ROLE,
		storage.id,
		`Storage Blob Data Contributor on ${cfg.storageAccount}`,
	)
	ensureRoleAssignment(
		cfg,
		uami.principalId,
		COGNITIVE_SERVICES_USER_ROLE,
		cfg.foundryResourceId,
		'Cognitive Services User on AI Foundry',
	)

	if (!azExists(cfg, ['containerapp', 'env', 'show', '-g', cfg.resourceGroup, '-n', cfg.caeName])) {
		console.log(`==> Creating Container Apps Environment ${cfg.caeName}`)
		azJson(cfg, [
			'containerapp',
			'env',
			'create',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.caeName,
			'-l',
			cfg.location,
			'--logs-destination',
			'none',
		])
	}

	const cae = azJson<{ properties: { defaultDomain: string } }>(cfg, [
		'containerapp',
		'env',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.caeName,
	])
	const origin = `https://${cfg.appName}.${cae.properties.defaultDomain}`
	console.log('\nProvision complete:')
	console.log(`  ACR:             ${acr.loginServer}`)
	console.log(`  UAMI Client ID:  ${uami.clientId}`)
	console.log(
		`  State Blob URL:  https://${cfg.storageAccount}.blob.core.windows.net/${cfg.blobContainerName}/larky.db`,
	)
	console.log(`  Expected Origin: ${origin}`)
	console.log(`  Entra SPA URI:   ${origin}/auth/callback`)
}

function buildAndPush(cfg: DeployConfig): void {
	const sha = getGitSha()
	const cli = resolveContainerCli()
	const acr = azJson<{ loginServer: string }>(cfg, [
		'acr',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.acrName,
	])
	const imageRef = `${acr.loginServer}/larky:${sha}`
	const workDir = mkdtempSync(join(tmpdir(), 'larky-build-'))

	try {
		const archive = join(workDir, 'src.tar')
		run('git', ['archive', '--format=tar', `--output=${archive}`, 'HEAD'])
		run('tar', ['-xf', archive, '-C', workDir])
		rmSync(archive)

		console.log(`==> Building ${imageRef} (${cli}, linux/amd64)`)
		if (cli === 'container') {
			const dns = detectHostDns()
			run(
				'container',
				[
					'build',
					'-c',
					'4',
					'-m',
					'6G',
					'--platform',
					'linux/amd64',
					'--build-arg',
					`BUN_CONFIG_REGISTRY=${cfg.npmRegistry}`,
					...(dns ? ['--dns', dns] : []),
					'-t',
					imageRef,
					workDir,
				],
				{ capture: false },
			)

			const token = run('az', [
				'acr',
				'login',
				'-n',
				cfg.acrName,
				'--subscription',
				cfg.subscriptionId,
				'--expose-token',
				'--only-show-errors',
				'--output',
				'tsv',
				'--query',
				'accessToken',
			])

			const ociTar = join(workDir, 'image-oci.tar')
			const ociDir = join(workDir, 'image-oci')
			run('container', ['image', 'save', '--platform', 'linux/amd64', '-o', ociTar, imageRef], {
				capture: false,
			})
			run('mkdir', ['-p', ociDir])
			run('tar', ['-xf', ociTar, '-C', ociDir])
			run(
				'crane',
				[
					'auth',
					'login',
					acr.loginServer,
					'-u',
					'00000000-0000-0000-0000-000000000000',
					'--password-stdin',
				],
				{ capture: false, input: token },
			)
			run('crane', ['push', ociDir, imageRef], { capture: false })
		} else {
			run(
				'docker',
				[
					'build',
					'--platform',
					'linux/amd64',
					'--build-arg',
					`BUN_CONFIG_REGISTRY=${cfg.npmRegistry}`,
					'-t',
					imageRef,
					workDir,
				],
				{ capture: false },
			)
			run('az', ['acr', 'login', '-n', cfg.acrName, '--subscription', cfg.subscriptionId], {
				capture: false,
			})
			run('docker', ['push', imageRef], { capture: false })
		}

		const repoInfo = azJson<{ digest: string }>(cfg, [
			'acr',
			'repository',
			'show',
			'-n',
			cfg.acrName,
			'--image',
			`larky:${sha}`,
		])
		console.log(`Published ${imageRef} (${repoInfo.digest})`)
	} finally {
		rmSync(workDir, { recursive: true, force: true })
	}
}

function readExistingAcaSecret(cfg: DeployConfig, secretName: string): string {
	const res = spawnSync(
		'az',
		[
			'containerapp',
			'secret',
			'show',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.appName,
			'--secret-name',
			secretName,
			'--subscription',
			cfg.subscriptionId,
			'--only-show-errors',
			'--query',
			'value',
			'-o',
			'tsv',
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
	)
	if (res.status !== 0) return ''
	return res.stdout?.trim() ?? ''
}

type ExistingAcaState = {
	customDomains: Array<{ name: string; bindingType?: string; certificateId?: string }>
	publicOrigin: string
}

function readExistingAcaState(cfg: DeployConfig): ExistingAcaState {
	const res = spawnSync(
		'az',
		[
			'containerapp',
			'show',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.appName,
			'--subscription',
			cfg.subscriptionId,
			'--only-show-errors',
			'-o',
			'json',
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
	)
	if (res.status !== 0 || !res.stdout?.trim()) {
		return { customDomains: [], publicOrigin: '' }
	}
	try {
		const parsed = JSON.parse(res.stdout) as {
			properties?: {
				configuration?: {
					ingress?: {
						customDomains?: Array<{
							name: string
							bindingType?: string
							certificateId?: string
						}> | null
					}
				}
				template?: {
					containers?: Array<{
						env?: Array<{ name?: string; value?: string }>
					}>
				}
			}
		}
		const customDomains = parsed.properties?.configuration?.ingress?.customDomains ?? []
		const env = parsed.properties?.template?.containers?.[0]?.env ?? []
		const publicOrigin =
			env.find((entry) => entry.name === 'LARKY_PUBLIC_ORIGIN')?.value?.trim() ?? ''
		return { customDomains, publicOrigin }
	} catch {
		return { customDomains: [], publicOrigin: '' }
	}
}

function deploy(cfg: DeployConfig): void {
	const sha = process.env.IMAGE_TAG?.trim() || getGitSha()
	const cae = azJson<{ id: string; properties: { defaultDomain: string } }>(cfg, [
		'containerapp',
		'env',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.caeName,
	])
	const uami = azJson<{ id: string; clientId: string }>(cfg, [
		'identity',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.uamiName,
	])
	const acr = azJson<{ loginServer: string }>(cfg, [
		'acr',
		'show',
		'-g',
		cfg.resourceGroup,
		'-n',
		cfg.acrName,
	])
	const img = azJson<{ digest: string }>(cfg, [
		'acr',
		'repository',
		'show',
		'-n',
		cfg.acrName,
		'--image',
		`larky:${sha}`,
	])

	const exists = azExists(cfg, ['containerapp', 'show', '-g', cfg.resourceGroup, '-n', cfg.appName])
	const existingState = exists ? readExistingAcaState(cfg) : { customDomains: [], publicOrigin: '' }
	const origin =
		process.env.LARKY_PUBLIC_ORIGIN?.trim() ||
		existingState.publicOrigin ||
		`https://${cfg.appName}.${cae.properties.defaultDomain}`

	const existingAuthSecret = exists ? readExistingAcaSecret(cfg, 'auth-secret') : ''
	const existingAdminToken = exists ? readExistingAcaSecret(cfg, 'admin-token') : ''
	const authSecret =
		process.env.LARKY_AUTH_SECRET?.trim() ||
		existingAuthSecret ||
		randomBytes(32).toString('base64url')
	const adminToken = process.env.LARKY_ADMIN_TOKEN?.trim() || existingAdminToken
	const stateBlobUrl = `https://${cfg.storageAccount}.blob.core.windows.net/${cfg.blobContainerName}/larky.db`

	const defaultSeedRoutes = JSON.stringify([
		{
			id: 'mai',
			name: 'Azure AI Foundry · MAI Transcribe',
			modelName: '',
			prefix: '/mai',
			upstreamHost: cfg.foundryHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			allowedPathPrefixes: ['/speechtotext', '/mai/v1/realtime'],
			protocols: ['multipart', 'websocket'],
			modelMappings: {
				multipart: 'MAI-Transcribe-2.5',
				websocket: 'mai-transcribe-2-streaming',
			},
			allowedModels: [],
			description: 'Unified MAI Transcribe gateway with Admin-managed protocol-to-model mapping',
		},
		{
			id: 'mai-voice',
			name: 'Azure AI Foundry · MAI Voice',
			modelName: '',
			prefix: '/mai-voice',
			upstreamHost: cfg.foundryHost,
			stripPrefix: true,
			auth: { kind: 'entra_mi', scope: 'https://ai.azure.com/.default' },
			allowedPathPrefixes: ['/tts/cognitiveservices'],
			protocols: ['rest'],
			modelMappings: {
				rest: 'MAI-Voice-2.1',
			},
			allowedModels: [],
			description: 'Unified MAI Voice TTS gateway with Admin-managed protocol-to-model mapping',
		},
	])

	const secrets: Array<{ name: string; value: string }> = [
		{ name: 'auth-secret', value: authSecret },
	]
	const envList: Array<{ name: string; value?: string; secretRef?: string }> = [
		{ name: 'HOST', value: '0.0.0.0' },
		{ name: 'PORT', value: '8080' },
		{ name: 'LARKY_DB_PATH', value: '/data/larky.db' },
		{ name: 'LARKY_STATE_BLOB_URL', value: stateBlobUrl },
		{ name: 'LARKY_STATIC_DIR', value: '/app/packages/web/dist' },
		{ name: 'AZURE_CLIENT_ID', value: uami.clientId },
		{ name: 'LARKY_PUBLIC_ORIGIN', value: origin },
		{ name: 'AUTH_MICROSOFT_ENTRA_ID_ID', value: cfg.entraClientId },
		{ name: 'AUTH_MICROSOFT_ENTRA_ID_TENANT_ID', value: cfg.entraTenantId },
		{ name: 'LARKY_ADMIN_ALLOWED_OIDS', value: cfg.allowedOids },
		{ name: 'LARKY_ADMIN_ALLOWED_EMAILS', value: cfg.allowedEmails },
		{ name: 'LARKY_AUTH_SECRET', secretRef: 'auth-secret' },
		{ name: 'ROUTES_JSON', value: defaultSeedRoutes },
	]
	if (process.env.LARKY_SEED_KEYS_JSON?.trim()) {
		envList.push({ name: 'PROXY_KEYS_JSON', value: process.env.LARKY_SEED_KEYS_JSON.trim() })
	}
	if (adminToken) {
		secrets.push({ name: 'admin-token', value: adminToken })
		envList.push({ name: 'LARKY_ADMIN_TOKEN', secretRef: 'admin-token' })
	}

	const probe = {
		httpGet: { path: '/healthz', port: 8080, scheme: 'HTTP' },
		periodSeconds: 15,
		timeoutSeconds: 3,
		failureThreshold: 3,
	}

	const spec = {
		name: cfg.appName,
		type: 'Microsoft.App/containerApps',
		location: cfg.location,
		identity: {
			type: 'UserAssigned',
			userAssignedIdentities: { [uami.id]: {} },
		},
		properties: {
			managedEnvironmentId: cae.id,
			configuration: {
				activeRevisionsMode: 'Single',
				secrets,
				ingress: {
					external: true,
					allowInsecure: false,
					targetPort: 8080,
					transport: 'auto',
					traffic: [{ latestRevision: true, weight: 100 }],
					...(existingState.customDomains.length > 0
						? { customDomains: existingState.customDomains }
						: {}),
				},
				registries: [{ server: acr.loginServer, identity: uami.id }],
			},
			template: {
				containers: [
					{
						name: 'larky',
						image: `${acr.loginServer}/larky@${img.digest}`,
						resources: { cpu: 0.5, memory: '1Gi' },
						env: envList,
						probes: [
							{ ...probe, type: 'Startup', failureThreshold: 20 },
							{ ...probe, type: 'Liveness' },
							{ ...probe, type: 'Readiness' },
						],
					},
				],
				scale: { minReplicas: 1, maxReplicas: 1 },
			},
		},
	}

	const tmpDir = mkdtempSync(join(tmpdir(), 'larky-deploy-'))
	try {
		const specPath = join(tmpDir, 'containerapp.json')
		writeFileSync(specPath, JSON.stringify(spec, null, 2), { mode: 0o600 })
		console.log(
			`==> ${exists ? 'Updating' : 'Creating'} Container App ${cfg.appName} (${img.digest})`,
		)
		azJson(cfg, [
			'containerapp',
			exists ? 'update' : 'create',
			'-g',
			cfg.resourceGroup,
			'-n',
			cfg.appName,
			'--yaml',
			specPath,
		])
	} finally {
		rmSync(tmpDir, { recursive: true, force: true })
	}

	console.log('\nDeploy complete:')
	console.log(`  App URL:        ${origin}`)
	console.log(`  Admin Console:  ${origin}/admin/`)
	console.log(`  Entra Redirect: ${origin}/auth/callback`)
	console.log(`  Health check:   ${origin}/healthz`)
}

const command = process.argv[2]
if (!command || !['plan', 'provision', 'build', 'deploy'].includes(command)) {
	console.error('Usage: bun run scripts/deploy-azure.ts <plan|provision|build|deploy>')
	process.exit(1)
}

const cfg = loadConfig(process.env)
if (command === 'plan') {
	console.log(JSON.stringify(cfg, null, 2))
} else if (command === 'provision') {
	provision(cfg)
} else if (command === 'build') {
	buildAndPush(cfg)
} else if (command === 'deploy') {
	deploy(cfg)
}
