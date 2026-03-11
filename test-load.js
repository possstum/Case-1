async function runLoadTest(concurrentUsers, queriesPerUser) {
    console.log(`Starting load test: ${concurrentUsers} users, ${queriesPerUser} queries each.`);
    const queries = ["artist alpha", "artist beta", "artist gamma", "artist delta", "artist epsilon"];
    
    let totalRequests = 0;
    let successfulRequests = 0;
    let rateLimitedRequests = 0;
    let failedRequests = 0;
    let latencies = [];

    const startTotalTime = performance.now();

    const userSimulations = Array.from({ length: concurrentUsers }).map(async (_, userIndex) => {
        // Simple artificial delay to stagger starts slightly
        await new Promise(r => setTimeout(r, Math.random() * 1000));
        
        for (let q = 0; q < queriesPerUser; q++) {
            const query = queries[q % queries.length];
            const startReqTime = performance.now();
            
            try {
                // Hitting the local Next.js server
                const res = await fetch(`http://localhost:3000/api/search?q=${encodeURIComponent(query)}`, {
                    headers: {
                        // Simulate different IPs for rate limiting context
                        'x-forwarded-for': `192.168.1.${userIndex % 255}`
                    }
                });
                
                const endReqTime = performance.now();
                latencies.push(endReqTime - startReqTime);
                totalRequests++;

                if (res.status === 200) {
                    successfulRequests++;
                } else if (res.status === 429) {
                    rateLimitedRequests++;
                } else {
                    failedRequests++;
                    console.error(`Status ${res.status}:`, await res.text());
                }
            } catch (error) {
                totalRequests++;
                failedRequests++;
                console.error(`Request Failed:`, error.message);
            }
            
            // Wait slightly between queries
            await new Promise(r => setTimeout(r, 200 + Math.random() * 500));
        }
    });

    await Promise.all(userSimulations);
    const endTotalTime = performance.now();

    // Calculate metrics
    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)] || 0;
    const avg = latencies.length ? latencies.reduce((a, b) => a + b) / latencies.length : 0;

    console.log("\n--- TEST RESULTS ---");
    console.log(`Total Time: ${((endTotalTime - startTotalTime) / 1000).toFixed(2)}s`);
    console.log(`Total Requests: ${totalRequests}`);
    console.log(`Successful: ${successfulRequests}`);
    console.log(`Rate Limited: ${rateLimitedRequests}`);
    console.log(`Failed: ${failedRequests}`);
    console.log(`Avg Latency: ${avg.toFixed(2)}ms`);
    console.log(`P95 Latency: ${p95.toFixed(2)}ms`);
}

runLoadTest(100, 5);
