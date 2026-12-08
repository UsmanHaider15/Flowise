import fetch from 'node-fetch'
import { TOOL_ARGS_PREFIX } from '../../../src/agents'
import { createSitelasTools } from './core'

jest.mock('node-fetch', () => jest.fn())

const mockFetch = fetch as unknown as jest.MockedFunction<typeof fetch>

const jsonResponse = (status: number, body: any): any => ({
    ok: status < 400,
    status,
    statusText: status < 400 ? 'OK' : 'Error',
    text: async () => JSON.stringify(body)
})

const output = (result: string) => result.split(TOOL_ARGS_PREFIX)[0]

const getTool = (name: string, extra: Record<string, any> = {}) => {
    const tool = createSitelasTools({ apiKey: 'stl_pat_test', baseUrl: 'https://sitelas.test/', ...extra }).find((t) => t.name === name)
    if (!tool) throw new Error(`no tool ${name}`)
    return tool
}

describe('Sitelas tools', () => {
    beforeEach(() => {
        mockFetch.mockReset()
    })

    it('creates all six tools when no action is selected, and only the selected ones otherwise', () => {
        expect(createSitelasTools({ apiKey: 'k' }).map((t) => t.name)).toEqual([
            'sitelas_list_sites',
            'sitelas_list_templates',
            'sitelas_create_site',
            'sitelas_ask_assistant',
            'sitelas_get_request',
            'sitelas_list_submissions'
        ])
        expect(createSitelasTools({ apiKey: 'k', actions: ['listSites', 'getRequest'] }).map((t) => t.name)).toEqual([
            'sitelas_list_sites',
            'sitelas_get_request'
        ])
    })

    it('lists sites with the API key as a bearer token', async () => {
        mockFetch.mockResolvedValueOnce(jsonResponse(200, [{ id: 's1', subdomain: 'acme' }]))
        const result = await getTool('sitelas_list_sites').call({})
        expect(JSON.parse(output(result))).toEqual([{ id: 's1', subdomain: 'acme' }])
        const [url, init] = mockFetch.mock.calls[0]
        expect(url).toBe('https://sitelas.test/api/v1/sites')
        expect((init?.headers as any).Authorization).toBe('Bearer stl_pat_test')
    })

    it('creates a site and returns a refusal as readable text', async () => {
        mockFetch.mockResolvedValueOnce(
            jsonResponse(403, { error: { code: 'account_too_new', message: 'Accounts can create sites after 3 days.' } })
        )
        const result = await getTool('sitelas_create_site').call({ template: 'soffit', name: 'Acme Roofing' })
        expect(output(result)).toBe('Error creating site: Accounts can create sites after 3 days. (account_too_new, HTTP 403)')
        const [url, init] = mockFetch.mock.calls[0]
        expect(url).toBe('https://sitelas.test/api/v1/sites')
        expect(init?.method).toBe('POST')
        expect(JSON.parse(init?.body as string)).toEqual({ template: 'soffit', name: 'Acme Roofing' })
    })

    it('lists submissions with a clamped limit and form type', async () => {
        mockFetch.mockResolvedValueOnce(jsonResponse(200, []))
        await getTool('sitelas_list_submissions').call({ siteId: 's1', limit: 500, formType: 'quote' })
        expect(mockFetch.mock.calls[0][0]).toBe('https://sitelas.test/api/v1/sites/s1/submissions?limit=100&form_type=quote')
    })

    it('asks the assistant without waiting, with a request id, then polls until it is done', async () => {
        mockFetch
            .mockResolvedValueOnce(jsonResponse(202, { id: 't1', status: 'working' }))
            .mockResolvedValueOnce(jsonResponse(200, { id: 't1', status: 'working' }))
            .mockResolvedValueOnce(jsonResponse(200, { id: 't1', status: 'completed', reply: 'Done' }))
        const result = await getTool('sitelas_ask_assistant', { pollIntervalMs: 1 }).call({
            siteId: 's1',
            instruction: 'Change the headline'
        })
        expect(JSON.parse(output(result))).toEqual({ id: 't1', status: 'completed', reply: 'Done' })
        const body = JSON.parse(mockFetch.mock.calls[0][1]?.body as string)
        expect(body.wait).toBe(false)
        expect(body.instruction).toBe('Change the headline')
        expect(body.request_id).toMatch(/^[0-9a-f]{32}$/)
        expect(mockFetch.mock.calls[2][0]).toBe('https://sitelas.test/api/v1/assistant/tasks/t1')
    })

    it('retries the start once with the same request id when Sitelas is briefly unavailable', async () => {
        mockFetch
            .mockResolvedValueOnce(jsonResponse(503, { error: { code: 'unavailable', message: 'Try again' } }))
            .mockResolvedValueOnce(jsonResponse(200, { id: 't1', status: 'completed' }))
        await getTool('sitelas_ask_assistant').call({ siteId: 's1', instruction: 'x' })
        const first = JSON.parse(mockFetch.mock.calls[0][1]?.body as string)
        const second = JSON.parse(mockFetch.mock.calls[1][1]?.body as string)
        expect(second.request_id).toBe(first.request_id)
    })

    it('returns the request as still working, with a note, when a status check fails', async () => {
        mockFetch
            .mockResolvedValueOnce(jsonResponse(202, { id: 't1', status: 'working' }))
            .mockResolvedValueOnce(jsonResponse(502, { error: { code: 'bad_gateway', message: 'Bad gateway' } }))
        const result = JSON.parse(
            output(await getTool('sitelas_ask_assistant', { pollIntervalMs: 1 }).call({ siteId: 's1', instruction: 'x' }))
        )
        expect(result.status).toBe('working')
        expect(result.id).toBe('t1')
        expect(result.note).toContain('Do not send it again')
    })

    it('stops waiting at the deadline and returns the request as working', async () => {
        mockFetch.mockResolvedValueOnce(jsonResponse(202, { id: 't1', status: 'working' }))
        const result = JSON.parse(
            output(await getTool('sitelas_ask_assistant', { waitSeconds: 0 }).call({ siteId: 's1', instruction: 'x' }))
        )
        expect(result).toEqual({ id: 't1', status: 'working' })
        expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('reports a network failure as readable text', async () => {
        mockFetch.mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND'))
        const result = await getTool('sitelas_get_request').call({ requestId: 't1' })
        expect(output(result)).toBe('Error getting the request: Could not reach Sitelas: getaddrinfo ENOTFOUND (network_error)')
    })
})
