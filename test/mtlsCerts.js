const forge = require('node-forge');

function makeCert({ cn, issuer, isCa = false }) {
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const cert = forge.pki.createCertificate();
    
    cert.publicKey = keys.publicKey;
    cert.serialNumber = forge.util.bytesToHex(forge.random.getBytesSync(8)).replace(/^[89a-f]/, '1');
    cert.validity.notBefore = new Date(Date.now() - 60000);
    cert.validity.notAfter = new Date(Date.now() + 86400000);
    
    cert.setSubject([{ name: 'commonName', value: cn }]);
    cert.setIssuer((issuer ? issuer.cert : cert).subject.attributes);
    
    cert.setExtensions(
        isCa
            ? [
                { name: 'basicConstraints', cA: true },
                { name: 'keyUsage', keyCertSign: true, cRLSign: true }
            ]
            : [
                { name: 'basicConstraints', cA: false },
                { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
                { name: 'extKeyUsage', serverAuth: true, clientAuth: true },
                {
                    name: 'subjectAltName',
                    altNames: [
                        { type: 2, value: cn },
                        { type: 2, value: 'localhost' }
                    ]
                }
            ]
    );
    
    cert.sign((issuer ? issuer.keys : keys).privateKey, forge.md.sha256.create());
    
    return {
        keys,
        cert,
        pem: { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey) }
    };
}

function teamPki() {
    const ca = makeCert({ cn: 'msoa-team-ca', isCa: true });
    const rogueCa = makeCert({ cn: 'rogue-ca', isCa: true });
    
    const issue = (cn, by = ca) => makeCert({ cn, issuer: by }).pem;
    
    return {
        ca: ca.pem.cert,
        orders: issue('orders-service'),
        payments: issue('payments-service'),
        shipping: issue('shipping-service'),
        catalog: issue('catalog-service'),
        roguePayments: issue('payments-service', rogueCa)
    };
}

module.exports = { teamPki };