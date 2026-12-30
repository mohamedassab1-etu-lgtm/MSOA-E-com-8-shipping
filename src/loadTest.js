// LAB 9 - Problem 1: burns a fixed amount of CPU time per request.
// It measures the CPU time of the process (not the wall clock), so the
// cost of one request stays the same even if Kubernetes throttles the Pod.
function burnCpu(ms) {
    const start = process.cpuUsage();
    const targetMicros = ms * 1000;
    let x = 0;
    for (;;) {
        for (let i = 0; i < 10000; i++) x += Math.sqrt(i + x % 7);
        const used = process.cpuUsage(start);
        if (used.user + used.system >= targetMicros) {
            return (used.user + used.system) / 1000;
        }
    }
}

module.exports = { burnCpu };