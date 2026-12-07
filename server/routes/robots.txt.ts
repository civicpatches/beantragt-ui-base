import { isRobotsNoindex } from '#shared/robots';
import { buildRobotsTxt } from '../utils/public-robots';

export default defineEventHandler((event) => {
    const method = getMethod(event).toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
        setResponseStatus(event, 405, 'Method Not Allowed');
        setHeader(event, 'Allow', 'GET, HEAD');
        setHeader(event, 'Content-Type', 'text/plain; charset=utf-8');
        return 'Method Not Allowed\n';
    }

    const config = useRuntimeConfig(event);
    const noindex = isRobotsNoindex(config.public?.robotsNoindex);
    setHeader(event, 'Content-Type', 'text/plain; charset=utf-8');
    setHeader(event, 'Cache-Control', 'public, max-age=300');
    return method === 'HEAD' ? '' : buildRobotsTxt(noindex);
});
