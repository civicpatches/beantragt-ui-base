const SCOPE_PARAMS = new Set(['workspace', 'organisation']);

function propertyName(node) {
    if (!node.computed && node.property.type === 'Identifier') return node.property.name;
    return node.property.type === 'Literal' ? node.property.value : undefined;
}

function isParams(node) {
    const member = node?.type === 'ChainExpression' ? node.expression : node;
    return member?.type === 'MemberExpression' && propertyName(member) === 'params';
}

export default {
    meta: {
        type: 'problem',
        schema: [],
        messages: {
            scope: 'Use publicWorkspaceFromRoute() to read workspace scope.'
        }
    },
    create(context) {
        return {
            MemberExpression(node) {
                if (isParams(node.object) && SCOPE_PARAMS.has(propertyName(node))) context.report({ node, messageId: 'scope' });
            },
            'VariableDeclarator[id.type="ObjectPattern"]'(node) {
                if (!isParams(node.init)) return;
                for (const property of node.id.properties) {
                    const name = property.key?.name ?? property.key?.value;
                    if (SCOPE_PARAMS.has(name)) context.report({ node: property, messageId: 'scope' });
                }
            }
        };
    }
};
