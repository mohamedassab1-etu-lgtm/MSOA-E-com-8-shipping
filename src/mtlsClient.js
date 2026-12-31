const fs = require('fs');
const path = require('path');
const https = require('https');
const { HttpError } = require('./errors');

// LAB9 Problem 3: HTTPS client that presents the shipping-service certificate (mTLS)
// and only trusts servers signed by the team CA.
function readCerts(dir) {
    const read = (name) => fs.readFileSync(path.join(dir, name));
    return { key: read('tls.key'), cert: read('tls.crt'), ca: read('ca.crt') };
}

function createMtlsClient({ key, cert, ca, timeoutMs = 5000 }) {
    // keepAlive: the TLS handshake is done once per connection, not once per request
    const agent = new https.Agent({ key, cert, ca, keepAlive: true, minVersion: 'TLSv1.2' });
    
    function requestJson(url, { method = 'GET', headers = {}, body } = {}) {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        
        return new Promise((resolve, reject) => {
            const req = https.request(
                url,
                {
                    method,
                    agent,
                    timeout: timeoutMs,
                    headers: { 'Content-Type': 'application/json', ...headers }
                },
                (res) => {
                    let text = '';
                    res.setEncoding('utf8');
                    res.on('data', (chunk) => {
                        text += chunk;
                    });
                    res.on('end', () => {
                        let data = null;
                        try {
                            data = text ? JSON.parse(text) : null;
                        } catch (_) {
                            /* no JSON body */
                        }
                        const status = res.statusCode;
                        resolve({ ok: status >= 200 && status < 300, status, data });
                    });
                }
            );
            
            req.on('timeout', () => req.destroy(new Error('timeout')));
            
            // Handshake refused, unknown CA, wrong host name, Orders down...
            req.on('error', (e) => {
                console.warn('[Shipping][mTLS] call to Orders failed:', e.code || e.message);
                reject(new HttpError(502, 'Upstream service unavailable'));
            });
            
            req.end(payload);
        });
    }
    return { requestJson, close: () => agent.destroy() };
}
module.exports = { readCerts, createMtlsClient };
