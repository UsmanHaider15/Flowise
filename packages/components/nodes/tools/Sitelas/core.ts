import { z } from 'zod/v3'
import fetch from 'node-fetch'
import { v4 as uuidv4 } from 'uuid'
import { DynamicStructuredTool } from '../OpenAPIToolkit/core'
import { TOOL_ARGS_PREFIX, formatToolError } from '../../../src/agents'

export const desc = `Use this when you want to build, change and run websites on Sitelas`

export const SITELAS_BASE_URL = 'https://sitelas.com'

/** How long Ask Assistant waits for the assistant before returning the request as still working */
export const DEFAULT_WAIT_SECONDS = 600
const POLL_INTERVAL_MS = 5000
const REQUEST_TIMEOUT_MS = 30000
/** Starting an assistant request answers at once, but give it room */
const START_TIMEOUT_MS = 120000
/** Worth one retry of the POST: no answer, or the service briefly unavailable */
const RETRY_STATUSES = [0, 502, 503, 504]

export interface SitelasToolOptions {
    apiKey: string
    actions?: string[]
    /** Defaults to https://sitelas.com */
    baseUrl?: string
    /** Ask Assistant: how long to wait for the result, in seconds */
    waitSeconds?: number
    /** Ask Assistant: how often to check on a running request, in milliseconds */
    pollIntervalMs?: number
}

export class SitelasApiError extends Error {
    status: number
    code: string

    constructor(status: number, code: string, message: string) {
        super(message)
        this.status = status
        this.code = code
    }
}

const describeError = (error: unknown): string => {
    if (error instanceof SitelasApiError) {
        return error.status ? `${error.message} (${error.code}, HTTP ${error.status})` : `${error.message} (${error.code})`
    }
    return error instanceof Error ? error.message : String(error)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Schemas

const NoInputSchema = z.object({})

const CreateSiteSchema = z.object({
    template: z.string().describe('Template slug from sitelas_list_templates.'),
    name: z.string().describe('The business or site name, up to 60 characters.'),
    subdomain: z.string().optional().describe("Optional address: 3-32 of a-z, 0-9 and '-' (name.sitelas.com).")
})

const AskAssistantSchema = z.object({
    siteId: z.string().describe('The site id from sitelas_list_sites.'),
    instruction: z
        .string()
        .describe(
            "What to do, in plain words, up to 4000 characters: e.g. 'Rewrite the home page for a family bakery in Austin, add an opening-hours section and a contact form.'"
        ),
    imageUrls: z.array(z.string()).optional().describe('Up to 5 public https image URLs it may use.')
})

const GetRequestSchema = z.object({
    requestId: z.string().describe('The id sitelas_ask_assistant returned.')
})

const ListSubmissionsSchema = z.object({
    siteId: z.string().describe('The site id from sitelas_list_sites.'),
    limit: z.number().optional().default(20).describe('How many, newest first (1-100).'),
    formType: z.string().optional().describe('Only this kind: contact, quote, booking, ...')
})

class BaseSitelasTool extends DynamicStructuredTool {
    protected apiKey: string = ''
    protected sitelasBaseUrl: string = SITELAS_BASE_URL

    constructor(args: any) {
        super(args)
        this.apiKey = args.apiKey ?? ''
        this.sitelasBaseUrl = (args.sitelasBaseUrl || SITELAS_BASE_URL).replace(/\/+$/, '')
    }

    async sitelasRequest({
        path,
        method = 'GET',
        body,
        query,
        timeoutMs = REQUEST_TIMEOUT_MS
    }: {
        path: string
        method?: string
        body?: any
        query?: Record<string, string | number | undefined>
        timeoutMs?: number
    }): Promise<any> {
        const url = new URL(`${this.sitelasBaseUrl}/api/v1${path}`)
        for (const [key, value] of Object.entries(query ?? {})) {
            if (value !== undefined && value !== '') url.searchParams.append(key, String(value))
        }

        const headers: Record<string, string> = {
            Authorization: `Bearer ${this.apiKey}`,
            Accept: 'application/json',
            'User-Agent': 'flowise-sitelas-tool'
        }
        if (body !== undefined) headers['Content-Type'] = 'application/json'

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        let response
        try {
            response = await fetch(url.toString(), {
                method,
                headers,
                body: body !== undefined ? JSON.stringify(body) : undefined,
                signal: controller.signal as any
            })
        } catch (error) {
            throw new SitelasApiError(0, 'network_error', `Could not reach Sitelas: ${describeError(error)}`)
        } finally {
            clearTimeout(timer)
        }

        const text = await response.text()
        let data: any = undefined
        try {
            data = text ? JSON.parse(text) : undefined
        } catch (e) {
            data = undefined
        }

        if (!response.ok) {
            const error = data && typeof data === 'object' ? data.error : undefined
            throw new SitelasApiError(
                response.status,
                error?.code || 'http_error',
                error?.message || response.statusText || 'Request failed'
            )
        }

        return data
    }

    /** Successful results go back as JSON; API errors as readable text the agent can act on */
    protected async respond(label: string, params: any, run: () => Promise<any>): Promise<string> {
        try {
            const result = await run()
            return JSON.stringify(result) + TOOL_ARGS_PREFIX + JSON.stringify(params)
        } catch (error) {
            return formatToolError(`Error ${label}: ${describeError(error)}`, params)
        }
    }
}

class ListSitesTool extends BaseSitelasTool {
    constructor(args: any) {
        super({
            ...args,
            name: 'sitelas_list_sites',
            description:
                'List the websites on the Sitelas account: id, subdomain, whether it is published, its preview or live URL and plan. Call this first to find the site id the other Sitelas tools need.',
            schema: NoInputSchema,
            baseUrl: '',
            method: 'GET',
            headers: {}
        })
    }

    async _call(arg: any): Promise<string> {
        return this.respond('listing sites', arg, () => this.sitelasRequest({ path: '/sites' }))
    }
}

class ListTemplatesTool extends BaseSitelasTool {
    constructor(args: any) {
        super({
            ...args,
            name: 'sitelas_list_templates',
            description:
                'List Sitelas website templates (slug, name, category, one-line description). Pick the one that best fits the business before creating a site.',
            schema: NoInputSchema,
            baseUrl: '',
            method: 'GET',
            headers: {}
        })
    }

    async _call(arg: any): Promise<string> {
        return this.respond('listing templates', arg, () => this.sitelasRequest({ path: '/templates' }))
    }
}

class CreateSiteTool extends BaseSitelasTool {
    constructor(args: any) {
        super({
            ...args,
            name: 'sitelas_create_site',
            description:
                "Create a new website on Sitelas from a template, as a draft (not published). Returns the site id and its preview URL. To fill it with the business's own words, photos and pages, follow up with sitelas_ask_assistant.",
            schema: CreateSiteSchema,
            baseUrl: '',
            method: 'POST',
            headers: {}
        })
    }

    async _call(arg: any): Promise<string> {
        const body: Record<string, string> = { template: arg.template, name: arg.name }
        if (arg.subdomain) body.subdomain = arg.subdomain
        return this.respond('creating site', arg, () => this.sitelasRequest({ path: '/sites', method: 'POST', body }))
    }
}

class AskAssistantTool extends BaseSitelasTool {
    protected waitSeconds: number = DEFAULT_WAIT_SECONDS
    protected pollIntervalMs: number = POLL_INTERVAL_MS

    constructor(args: any) {
        super({
            ...args,
            name: 'sitelas_ask_assistant',
            description:
                "Ask the Sitelas website assistant to change a site: copy, pages, sections, images, theme, SEO, collections. It does the work and replies with what it did and a preview URL. It never publishes: the change waits for the owner's approval (awaiting_approval, approve_url). Uses the owner's Sitelas AI credits. Can take a few minutes; if it is still running it returns status 'working' and an id for sitelas_get_request.",
            schema: AskAssistantSchema,
            baseUrl: '',
            method: 'POST',
            headers: {}
        })
        if (typeof args.waitSeconds === 'number' && args.waitSeconds >= 0) this.waitSeconds = args.waitSeconds
        if (typeof args.pollIntervalMs === 'number' && args.pollIntervalMs > 0) this.pollIntervalMs = args.pollIntervalMs
    }

    async _call(arg: any): Promise<string> {
        return this.respond('asking the assistant', arg, () => this.ask(arg))
    }

    /**
     * Starts the request without waiting (wait: false), then checks on it until it is done or the deadline passes.
     * Each call sends its own request_id, so a retry after a dropped connection returns the same request
     * instead of starting (and charging) a second one.
     */
    private async ask(arg: any): Promise<any> {
        const deadline = Date.now() + this.waitSeconds * 1000
        const left = () => deadline - Date.now()

        const body: Record<string, any> = {
            instruction: arg.instruction,
            wait: false,
            request_id: uuidv4().replace(/-/g, '')
        }
        if (Array.isArray(arg.imageUrls) && arg.imageUrls.length) body.image_urls = arg.imageUrls.slice(0, 5)

        const path = `/sites/${encodeURIComponent(arg.siteId)}/assistant`
        let task: any
        try {
            task = await this.sitelasRequest({
                path,
                method: 'POST',
                body,
                timeoutMs: Math.min(START_TIMEOUT_MS, Math.max(15000, left()))
            })
        } catch (error) {
            if (!(error instanceof SitelasApiError) || !RETRY_STATUSES.includes(error.status)) throw error
            // Same request_id: if the first attempt reached Sitelas, this returns that request rather than starting another.
            task = await this.sitelasRequest({ path, method: 'POST', body, timeoutMs: 15000 })
        }

        while (task?.status === 'working' && left() > 0) {
            await sleep(Math.min(this.pollIntervalMs, left()))
            try {
                task = await this.sitelasRequest({
                    path: `/assistant/tasks/${encodeURIComponent(task.id)}`,
                    timeoutMs: Math.max(1000, Math.min(REQUEST_TIMEOUT_MS, left()))
                })
            } catch (error) {
                return {
                    ...task,
                    note: `Could not check on the request just now (${describeError(
                        error
                    )}). It is still running: check it later with its id. Do not send it again.`
                }
            }
        }
        return task
    }
}

class GetRequestTool extends BaseSitelasTool {
    constructor(args: any) {
        super({
            ...args,
            name: 'sitelas_get_request',
            description:
                "Check an assistant request that came back with status 'working': returns its status now, and the reply and preview URL once it is done.",
            schema: GetRequestSchema,
            baseUrl: '',
            method: 'GET',
            headers: {}
        })
    }

    async _call(arg: any): Promise<string> {
        return this.respond('getting the request', arg, () =>
            this.sitelasRequest({ path: `/assistant/tasks/${encodeURIComponent(arg.requestId)}` })
        )
    }
}

class ListSubmissionsTool extends BaseSitelasTool {
    constructor(args: any) {
        super({
            ...args,
            name: 'sitelas_list_submissions',
            description: 'Read the newest form submissions (contact, quote and booking requests) visitors sent through a Sitelas site.',
            schema: ListSubmissionsSchema,
            baseUrl: '',
            method: 'GET',
            headers: {}
        })
    }

    async _call(arg: any): Promise<string> {
        const limit = Math.max(1, Math.min(Math.floor(Number(arg.limit) || 20), 100))
        return this.respond('listing submissions', arg, () =>
            this.sitelasRequest({
                path: `/sites/${encodeURIComponent(arg.siteId)}/submissions`,
                query: { limit, form_type: arg.formType }
            })
        )
    }
}

export const SITELAS_ACTIONS = ['listSites', 'listTemplates', 'createSite', 'askAssistant', 'getRequest', 'listSubmissions'] as const

export const createSitelasTools = (options: SitelasToolOptions): DynamicStructuredTool[] => {
    const actions = options.actions?.length ? options.actions : [...SITELAS_ACTIONS]
    const args = {
        apiKey: options.apiKey,
        sitelasBaseUrl: options.baseUrl,
        waitSeconds: options.waitSeconds,
        pollIntervalMs: options.pollIntervalMs
    }
    const tools: DynamicStructuredTool[] = []

    if (actions.includes('listSites')) tools.push(new ListSitesTool(args))
    if (actions.includes('listTemplates')) tools.push(new ListTemplatesTool(args))
    if (actions.includes('createSite')) tools.push(new CreateSiteTool(args))
    if (actions.includes('askAssistant')) tools.push(new AskAssistantTool(args))
    if (actions.includes('getRequest')) tools.push(new GetRequestTool(args))
    if (actions.includes('listSubmissions')) tools.push(new ListSubmissionsTool(args))

    return tools
}
