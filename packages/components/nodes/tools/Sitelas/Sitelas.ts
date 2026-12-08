import { convertMultiOptionsToStringArray, getCredentialData, getCredentialParam } from '../../../src/utils'
import { createSitelasTools, DEFAULT_WAIT_SECONDS } from './core'
import type { ICommonObject, INode, INodeData, INodeParams } from '../../../src/Interface'

class Sitelas_Tools implements INode {
    label: string
    name: string
    version: number
    type: string
    icon: string
    category: string
    description: string
    baseClasses: string[]
    credential: INodeParams
    inputs: INodeParams[]

    constructor() {
        this.label = 'Sitelas'
        this.name = 'sitelasTool'
        this.version = 1.0
        this.type = 'Sitelas'
        this.icon = 'sitelas.svg'
        this.category = 'Tools'
        this.description =
            'Build, change and run websites on Sitelas: list sites and templates, create a site, ask the website assistant for changes and read form submissions'
        this.baseClasses = ['Tool']
        this.credential = {
            label: 'Connect Credential',
            name: 'credential',
            type: 'credential',
            credentialNames: ['sitelasApi']
        }
        this.inputs = [
            {
                label: 'Actions',
                name: 'actions',
                type: 'multiOptions',
                description: 'Actions the agent can use. Leave empty to give it all of them',
                options: [
                    {
                        label: 'List Sites',
                        name: 'listSites',
                        description: 'List the websites on the account'
                    },
                    {
                        label: 'List Templates',
                        name: 'listTemplates',
                        description: 'List the website templates'
                    },
                    {
                        label: 'Create Site',
                        name: 'createSite',
                        description: 'Create a draft site from a template (needs a read & write key)'
                    },
                    {
                        label: 'Ask Assistant',
                        name: 'askAssistant',
                        description: "Ask the website assistant to change a site; uses the owner's AI credits (needs a read & write key)"
                    },
                    {
                        label: 'Get Request',
                        name: 'getRequest',
                        description: 'Check an assistant request that is still running'
                    },
                    {
                        label: 'List Form Submissions',
                        name: 'listSubmissions',
                        description: 'Read the newest form submissions sent through a site'
                    }
                ]
            },
            {
                label: 'Assistant Wait (seconds)',
                name: 'waitSeconds',
                type: 'number',
                description:
                    'How long Ask Assistant waits for the assistant before returning the request as still working (the agent can then check on it with Get Request)',
                default: DEFAULT_WAIT_SECONDS,
                additionalParams: true,
                optional: true
            }
        ]
    }

    async init(nodeData: INodeData, _: string, options: ICommonObject): Promise<any> {
        const credentialData = await getCredentialData(nodeData.credential ?? '', options)
        const apiKey = getCredentialParam('sitelasApiKey', credentialData, nodeData)

        if (!apiKey) {
            throw new Error('No Sitelas API key found in credential')
        }

        const actions = convertMultiOptionsToStringArray(nodeData.inputs?.actions)
        const waitSecondsInput = nodeData.inputs?.waitSeconds
        const waitSeconds =
            waitSecondsInput !== undefined && waitSecondsInput !== '' && !isNaN(Number(waitSecondsInput))
                ? Number(waitSecondsInput)
                : undefined

        return createSitelasTools({ apiKey, actions, waitSeconds })
    }
}

module.exports = { nodeClass: Sitelas_Tools }
