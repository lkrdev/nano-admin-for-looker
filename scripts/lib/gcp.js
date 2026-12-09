const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const { computeBuildHash } = require('../generate-hash');

function sanitizeHostForSecret(host) {
  const cleanHost = (host || '').trim().toLowerCase().replace(/:\d+$/, '');
  let sanitized = cleanHost.replace(/[^a-z0-9]/g, '_');
  if (sanitized.length > 180) {
    const hash = crypto.createHash('sha256').update(cleanHost).digest('hex').substring(0, 16);
    sanitized = `${sanitized.substring(0, 180)}_${hash}`;
  }
  return sanitized;
}

function loadLocalBuildHash() {
  try {
    return computeBuildHash();
  } catch (e) {
    return '';
  }
}

function resolveCanonicalGcfUrl(config) {
  if (!config || !config.gcp_region || !config.gcp_project_id || !config.gcf_name) {
    return '';
  }
  return `https://${config.gcp_region}-${config.gcp_project_id}.cloudfunctions.net/${config.gcf_name}`;
}

function resolveGcfUrl(config) {
  const canonicalUrl = resolveCanonicalGcfUrl(config);
  let gcfUrl = '';

  try {
    // For Gen 2 Cloud Functions, prefer the Cloud Run service URI (serviceConfig.uri)
    // as it is compatible with Looker Google Cloud core Controlled Native Egress.
    const runUri = execFileSync(
      'gcloud',
      ['functions', 'describe', config.gcf_name, `--region=${config.gcp_region}`, `--project=${config.gcp_project_id}`, '--format=value(serviceConfig.uri)'],
      { encoding: 'utf8', stdio: 'pipe' }
    ).trim();

    if (runUri && runUri.startsWith('http')) {
      return runUri;
    }

    const rawUrl = execFileSync(
      'gcloud',
      ['functions', 'describe', config.gcf_name, `--region=${config.gcp_region}`, `--project=${config.gcp_project_id}`, '--format=value(url)'],
      { encoding: 'utf8', stdio: 'pipe' }
    ).trim();

    if (rawUrl && rawUrl.startsWith('http')) {
      gcfUrl = rawUrl;
    }
  } catch (e) {}

  return gcfUrl || canonicalUrl;
}

function checkSecretsExistInGCP(projectId, instances = []) {
  if (!projectId) return false;
  let targetHosts = [];
  if (typeof instances === 'string' && instances.trim()) {
    targetHosts = [instances.trim()];
  } else if (Array.isArray(instances) && instances.length > 0) {
    targetHosts = instances.map(i => (typeof i === 'string' ? i : i?.looker_host)).filter(Boolean);
  } else if (instances && typeof instances === 'object' && instances.looker_host) {
    targetHosts = [instances.looker_host];
  }

  try {
    if (targetHosts.length > 0) {
      for (const host of targetHosts) {
        const sanitizedHost = sanitizeHostForSecret(host);
        execFileSync('gcloud', ['secrets', 'describe', `NANO_ADMIN_LOOKERSDK_CLIENT_ID_${sanitizedHost}`, `--project=${projectId}`], { stdio: 'ignore' });
        execFileSync('gcloud', ['secrets', 'describe', `NANO_ADMIN_LOOKERSDK_CLIENT_SECRET_${sanitizedHost}`, `--project=${projectId}`], { stdio: 'ignore' });
      }
      return true;
    }
    const output = execFileSync('gcloud', ['secrets', 'list', `--project=${projectId}`, '--filter=name ~ NANO_ADMIN_LOOKERSDK_CLIENT_ID_', '--format=value(name)'], { encoding: 'utf8', stdio: 'pipe' });
    return output.trim().length > 0;
  } catch (e) {
    return false;
  }
}

function buildDedicatedServiceAccountEmail(projectId) {
  return `nano-admin-gcf@${projectId}.iam.gserviceaccount.com`;
}

function discoverGcfServiceAccounts(projectId, gcfName, gcpRegion) {
  const defaultSaEmail = buildDedicatedServiceAccountEmail(projectId);
  const existingAccounts = [];
  try {
    const raw = execFileSync(
      'gcloud',
      ['iam', 'service-accounts', 'list', `--project=${projectId}`, '--format=json'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const parsed = JSON.parse(raw || '[]');
    for (const sa of parsed) {
      const email = String(sa?.email || '').trim();
      if (email && !email.endsWith('-compute@developer.gserviceaccount.com')) {
        existingAccounts.push({
          email,
          displayName: sa.displayName || ''
        });
      }
    }
  } catch (e) {}

  let currentFunctionSa = '';
  if (gcfName && gcpRegion) {
    try {
      const saEmail = execFileSync(
        'gcloud',
        ['functions', 'describe', gcfName, `--region=${gcpRegion}`, `--project=${projectId}`, '--format=value(serviceConfig.serviceAccountEmail)'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
      ).trim();
      if (saEmail && !saEmail.endsWith('-compute@developer.gserviceaccount.com')) {
        currentFunctionSa = saEmail;
      }
    } catch (e) {}
  }

  return {
    defaultSaEmail,
    existingAccounts,
    currentFunctionSa
  };
}

async function scanExistingResources(config, getLookerSaFn) {
  let gcpAccount = 'Unknown Account';
  try {
    gcpAccount = execFileSync('gcloud', ['config', 'get-value', 'account'], { encoding: 'utf8' }).trim();
  } catch (e) {}

  console.log('\n🔎 Scanning GCP environment for existing resources...');
  let secretHmacExists = false;
  try {
    execFileSync('gcloud', ['secrets', 'describe', 'GCF_HMAC_SECRET', `--project=${config.gcp_project_id}`], { stdio: 'ignore' });
    secretHmacExists = true;
  } catch (e) {}

  let functionExists = false;
  try {
    execFileSync('gcloud', ['functions', 'describe', config.gcf_name, `--region=${config.gcp_region}`, `--project=${config.gcp_project_id}`], { stdio: 'ignore' });
    functionExists = true;
  } catch (e) {}

  const gcfServiceAccountEmail = config.gcf_service_account || buildDedicatedServiceAccountEmail(config.gcp_project_id);
  let gcfServiceAccountExists = false;
  try {
    execFileSync(
      'gcloud',
      ['iam', 'service-accounts', 'describe', gcfServiceAccountEmail, `--project=${config.gcp_project_id}`],
      { stdio: 'ignore' }
    );
    gcfServiceAccountExists = true;
  } catch (e) {}

  const instances = Array.isArray(config.instances) && config.instances.length > 0
    ? config.instances
    : (config.looker_host ? [{ looker_host: config.looker_host }] : []);
  const plannedSecretNames = ['GCF_HMAC_SECRET'];
  for (const inst of instances) {
    if (inst?.looker_host) {
      const sanitizedHost = sanitizeHostForSecret(inst.looker_host);
      plannedSecretNames.push(`NANO_ADMIN_LOOKERSDK_CLIENT_ID_${sanitizedHost}`);
      plannedSecretNames.push(`NANO_ADMIN_LOOKERSDK_CLIENT_SECRET_${sanitizedHost}`);
    }
  }

  return {
    gcpAccount,
    secretHmacExists,
    functionExists,
    gcfServiceAccountEmail,
    gcfServiceAccountExists,
    plannedSecretNames
  };
}

function executeDeployCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['inherit', 'pipe', 'pipe'] });
    let stdoutBuffer = '';
    let stderrBuffer = '';

    child.stdout.on('data', (data) => {
      const str = data.toString();
      stdoutBuffer += str;
      process.stdout.write(str);
    });

    child.stderr.on('data', (data) => {
      const str = data.toString();
      stderrBuffer += str;
      process.stderr.write(str);
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdoutBuffer);
      } else {
        const error = new Error(`Command failed with code ${code}`);
        error.stderr = stderrBuffer;
        error.stdout = stdoutBuffer;
        reject(error);
      }
    });
  });
}

function printDrsTroubleshootingGuide(projectId) {
  console.log('\n======================================================');
  console.log('🚨 DOMAIN RESTRICTED SHARING (DRS) POLICY DETECTED');
  console.log('======================================================');
  console.log('The deployment failed because your Google Cloud Organization has');
  console.log('Domain Restricted Sharing (DRS) enabled. This policy prevents');
  console.log('making resources publicly accessible (assigning "allUsers").');
  console.log('\nSince Looker calls the backend Cloud Function, it requires public');
  console.log('(unauthenticated) access to allow the Extension to interact with it.');
  console.log('\nTo resolve this, you need to override the DRS policy for this project:');
  console.log('\nOption A: https://cloud.google.com/blog/topics/developers-practitioners/how-create-public-cloud-run-services-when-domain-restricted-sharing-enforced?e=48754805');
  console.log('\nOption B: Override via gcloud CLI (if you have Policy Admin permissions)');
  console.log('   Run the following commands in your terminal:');
  console.log('   Create a file policy.yaml:');
  console.log('   ---');
  console.log('   name: projects/' + projectId + '/policies/iam.allowedPolicyMemberDomains');
  console.log('   spec:');
  console.log('     rules:');
  console.log('     - allowAll: true');
  console.log('   ---');
  console.log('   Apply it:');
  console.log(`   gcloud org-policies set-policy policy.yaml --project=${projectId}`);
  console.log('======================================================\n');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableIamError(err) {
  const text = `${err?.message || ''} ${err?.stderr || ''}`.toLowerCase();
  return (
    text.includes('does not exist') ||
    text.includes('not found') ||
    text.includes('invalid_argument') ||
    text.includes('aborted') ||
    text.includes('concurrent')
  );
}

async function waitForServiceAccountPropagation(saEmail, projectId, maxAttempts = 6) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      execFileSync(
        'gcloud',
        ['iam', 'service-accounts', 'describe', saEmail, `--project=${projectId}`],
        { stdio: 'ignore' }
      );
      return;
    } catch (err) {
      if (attempt === maxAttempts) {
        throw new Error(`Timed out waiting for service account ${saEmail} to propagate in IAM.`);
      }
      await sleep(2000 * attempt);
    }
  }
}

async function bindSecretAccessorWithRetry(secretName, saEmail, projectId, maxAttempts = 6) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      execFileSync(
        'gcloud',
        [
          'secrets',
          'add-iam-policy-binding',
          secretName,
          `--member=serviceAccount:${saEmail}`,
          '--role=roles/secretmanager.secretAccessor',
          `--project=${projectId}`
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      );
      return;
    } catch (err) {
      const stderr = err?.stderr ? String(err.stderr).trim() : err?.message || String(err);
      if (attempt < maxAttempts && isRetryableIamError(err)) {
        const delayMs = 2000 * attempt;
        console.log(`⏳ Waiting ${delayMs / 1000}s for IAM propagation before retrying secret binding on ${secretName} (attempt ${attempt}/${maxAttempts})...`);
        await sleep(delayMs);
        continue;
      }
      throw new Error(`Failed to grant roles/secretmanager.secretAccessor on secret "${secretName}" to ${saEmail}: ${stderr}`);
    }
  }
}

async function deployGCF(config, lookerCreds) {
  console.log('\n☁️ Setting up Google Cloud deployment...');

  console.log('\n📦 Compiling backend TypeScript code and generating build hash...');
  execFileSync('npm', ['run', 'backend:build'], { stdio: 'inherit' });
  syncBackendLockfile();

  const localBuildHash = loadLocalBuildHash();
  console.log(`Local Build Hash is: ${localBuildHash}`);

  console.log(`Setting active GCP project to ${config.gcp_project_id}...`);
  execFileSync('gcloud', ['config', 'set', 'project', config.gcp_project_id], { stdio: 'inherit' });

  console.log('Enabling required Google Cloud APIs (Function, Secret Manager, Cloud Build)...');
  try {
    execFileSync('gcloud', ['services', 'enable', 'cloudfunctions.googleapis.com', 'cloudbuild.googleapis.com', 'artifactregistry.googleapis.com', 'secretmanager.googleapis.com'], { stdio: 'inherit' });
  } catch (e) {
    console.warn('⚠️ Warning: Failed to enable services automatically. Make sure they are enabled in your GCP project.');
  }

  const gcfServiceAccount = config.gcf_service_account || buildDedicatedServiceAccountEmail(config.gcp_project_id);
  console.log(`Ensuring dedicated least-privilege Cloud Function service account: ${gcfServiceAccount}...`);
  try {
    execFileSync(
      'gcloud',
      ['iam', 'service-accounts', 'describe', gcfServiceAccount, `--project=${config.gcp_project_id}`],
      { stdio: 'ignore' }
    );
    console.log(`✅ Reusing existing dedicated service account: ${gcfServiceAccount}`);
  } catch (e) {
    const saAccountId = gcfServiceAccount.split('@')[0];
    execFileSync(
      'gcloud',
      [
        'iam',
        'service-accounts',
        'create',
        saAccountId,
        `--project=${config.gcp_project_id}`,
        '--display-name=Nano Admin Backend Cloud Function SA'
      ],
      { stdio: 'inherit' }
    );
    console.log(`✅ Created dedicated service account: ${gcfServiceAccount}`);
    console.log('⏳ Waiting for new service account IAM propagation...');
    await waitForServiceAccountPropagation(gcfServiceAccount, config.gcp_project_id);
  }

  let secretManagerError = null;
  const secretBindings = [
    'GCF_HMAC_SECRET=GCF_HMAC_SECRET:latest'
  ];

  try {
    let hasHmac = false;
    try {
      execFileSync('gcloud', ['secrets', 'describe', 'GCF_HMAC_SECRET', `--project=${config.gcp_project_id}`], { stdio: 'ignore' });
      hasHmac = true;
      console.log('✅ GCF_HMAC_SECRET already exists in Secret Manager.');
    } catch (e) {
      console.log('Creating GCF_HMAC_SECRET secret in Secret Manager...');
      try {
        execFileSync('gcloud', ['secrets', 'create', 'GCF_HMAC_SECRET', '--replication-policy=automatic', `--project=${config.gcp_project_id}`], { stdio: 'inherit' });
      } catch (err) {}
    }

    if (!hasHmac) {
      const hmacSecret = crypto.randomBytes(32).toString('hex');
      console.log('Adding new secret version for GCF_HMAC_SECRET...');
      execFileSync('gcloud', ['secrets', 'versions', 'add', 'GCF_HMAC_SECRET', `--project=${config.gcp_project_id}`, '--data-file=-'], { input: hmacSecret, stdio: ['pipe', 'inherit', 'inherit'] });
    }

    await bindSecretAccessorWithRetry('GCF_HMAC_SECRET', gcfServiceAccount, config.gcp_project_id);

    const instances = Array.isArray(config.instances) && config.instances.length > 0
      ? config.instances
      : [{ looker_host: config.looker_host, looker_port: config.looker_port, looker_ssl: config.looker_ssl }];

    if (lookerCreds) {
      const multiMap = typeof lookerCreds === 'object' && lookerCreds.instances ? lookerCreds.instances : lookerCreds;

      for (const inst of instances) {
        const host = inst.looker_host;
        const creds = multiMap[host] || (host === config.looker_host ? lookerCreds : null);
        const sanitizedHost = sanitizeHostForSecret(host);
        const clientIdSecret = `NANO_ADMIN_LOOKERSDK_CLIENT_ID_${sanitizedHost}`;
        const clientSecretSecret = `NANO_ADMIN_LOOKERSDK_CLIENT_SECRET_${sanitizedHost}`;

        if (creds && creds.client_id && creds.client_secret) {
          console.log(`Configuring Secret Manager secret ${clientIdSecret}...`);
          try { execFileSync('gcloud', ['secrets', 'describe', clientIdSecret, `--project=${config.gcp_project_id}`], { stdio: 'ignore' }); }
          catch (e) { try { execFileSync('gcloud', ['secrets', 'create', clientIdSecret, '--replication-policy=automatic', `--project=${config.gcp_project_id}`], { stdio: 'inherit' }); } catch (err) {} }
          execFileSync('gcloud', ['secrets', 'versions', 'add', clientIdSecret, `--project=${config.gcp_project_id}`, '--data-file=-'], { input: creds.client_id, stdio: ['pipe', 'inherit', 'inherit'] });

          console.log(`Configuring Secret Manager secret ${clientSecretSecret}...`);
          try { execFileSync('gcloud', ['secrets', 'describe', clientSecretSecret, `--project=${config.gcp_project_id}`], { stdio: 'ignore' }); }
          catch (e) { try { execFileSync('gcloud', ['secrets', 'create', clientSecretSecret, '--replication-policy=automatic', `--project=${config.gcp_project_id}`], { stdio: 'inherit' }); } catch (err) {} }
          execFileSync('gcloud', ['secrets', 'versions', 'add', clientSecretSecret, `--project=${config.gcp_project_id}`, '--data-file=-'], { input: creds.client_secret, stdio: ['pipe', 'inherit', 'inherit'] });
        } else {
          console.log(`✅ Reusing existing Secret Manager secrets for host: ${host} (${clientIdSecret}, ${clientSecretSecret})`);
        }

        secretBindings.push(`${clientIdSecret}=${clientIdSecret}:latest`);
        secretBindings.push(`${clientSecretSecret}=${clientSecretSecret}:latest`);

        await bindSecretAccessorWithRetry(clientIdSecret, gcfServiceAccount, config.gcp_project_id);
        await bindSecretAccessorWithRetry(clientSecretSecret, gcfServiceAccount, config.gcp_project_id);
      }
    }
  } catch (smErr) {
    secretManagerError = smErr.message;
    console.warn(`⚠️ Warning: Secret Manager provisioning encountered an issue: ${smErr.message}`);
  }

  const allowedInstances = resolveAllowedInstances(config.instances, config.looker_host, config.looker_port);
  const instanceAuthModesEnv = resolveInstanceAuthModesEnv(config.instances, config.looker_host, config.looker_port, config.auth_mode);

  const ingressSettings = config.gcf_ingress_settings || 'all';
  const rawTimeout = Number.parseInt(String(config.gcf_timeout ?? 60), 10);
  const gcfTimeout = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 60;
  const rawCacheDuration = Number.parseInt(String(config.admin_pages_cache_duration_ms ?? 60000), 10);
  const cacheDurationMs =
    Number.isFinite(rawCacheDuration) && rawCacheDuration >= 0 ? rawCacheDuration : 60000;
  const cacheInvalidationSecretSha256 =
    typeof config.cache_invalidation_secret_sha256 === 'string'
      ? config.cache_invalidation_secret_sha256.trim().toLowerCase()
      : '';

  const envVars = [
    `BUILD_HASH=${localBuildHash}`,
    `LOOKER_ALLOWED_INSTANCES=${allowedInstances}`,
    `LOOKER_INSTANCE_AUTH_MODES=${instanceAuthModesEnv}`,
    `ADMIN_PAGES_CACHE_DURATION_MS=${cacheDurationMs}`
  ];
  if (cacheInvalidationSecretSha256) {
    envVars.push(`CACHE_INVALIDATION_SECRET_SHA256=${cacheInvalidationSecretSha256}`);
  }

  console.log(`\n🚀 Deploying Cloud Function: ${config.gcf_name} to region ${config.gcp_region}...`);
  console.log(`Configuring dedicated service account: [${gcfServiceAccount}]`);
  console.log(`Configuring instance allowlist: [${allowedInstances}]`);
  console.log(`Configuring instance auth modes: [${instanceAuthModesEnv}]`);
  console.log(`Configuring ingress settings: [${ingressSettings}]`);
  console.log(`Configuring function timeout: [${gcfTimeout}s]`);
  console.log(`Configuring index.md cache TTL: [${cacheDurationMs}ms]`);
  const deployArgs = [
    'functions',
    'deploy',
    config.gcf_name,
    '--gen2',
    '--runtime=nodejs24',
    `--region=${config.gcp_region}`,
    '--trigger-http',
    '--allow-unauthenticated',
    `--ingress-settings=${ingressSettings}`,
    `--timeout=${gcfTimeout}`,
    `--service-account=${gcfServiceAccount}`,
    '--entry-point=nanoAdminBackend',
    '--source=backend',
    `--set-env-vars=^|^${envVars.join('|')}`,
    `--set-secrets=${secretBindings.join(',')}`
  ];

  console.log(`Running deploy command:\ngcloud ${deployArgs.join(' ')}\n`);
  try {
    await executeDeployCommand('gcloud', deployArgs);
  } catch (error) {
    const isDrs = error.stderr && (
      error.stderr.includes('do not belong to a permitted customer') ||
      error.stderr.includes('allowedPolicyMemberDomains')
    );

    if (isDrs) {
      printDrsTroubleshootingGuide(config.gcp_project_id);
    }
    throw error;
  }

  console.log('Retrieving deployed Cloud Function URL...');
  const gcfUrl = resolveGcfUrl(config);

  if (!gcfUrl || !gcfUrl.startsWith('http')) {
    console.error(`\n💥 Fatal Error: Failed to resolve valid HTTP URL for Cloud Function "${config.gcf_name}". Received: "${gcfUrl}"`);
    process.exit(1);
  }

  console.log(`\n✅ Cloud Function deployed successfully at: ${gcfUrl}`);
  return { gcfUrl, secretManagerError };
}

async function deployExtensionToGCS(config) {
  const bucketName = config.gcs_bucket_name;
  console.log(`\n🪣 Configuring Google Cloud Storage Bucket: gs://${bucketName}...`);

  try {
    execFileSync('gcloud', ['storage', 'buckets', 'describe', `gs://${bucketName}`, `--project=${config.gcp_project_id}`], { stdio: 'ignore' });
    console.log(`✅ Bucket gs://${bucketName} already exists.`);
  } catch (e) {
    console.log(`Creating new storage bucket gs://${bucketName}...`);
    try {
      execFileSync('gcloud', ['storage', 'buckets', 'create', `gs://${bucketName}`, `--location=${config.gcp_region}`, `--project=${config.gcp_project_id}`], { stdio: 'inherit' });
      console.log('✅ Bucket created successfully.');
    } catch (createErr) {
      console.error(`❌ Failed to create bucket: ${createErr.message}`);
      process.exit(1);
    }
  }

  console.log(`Setting public read access on bucket gs://${bucketName}...`);
  try {
    execFileSync('gcloud', ['storage', 'buckets', 'add-iam-policy-binding', `gs://${bucketName}`, '--member=allUsers', '--role=roles/storage.objectViewer', `--project=${config.gcp_project_id}`], { stdio: 'ignore' });
    console.log(`✅ Granted public read access to allUsers.`);
  } catch (iamErr) {
    console.warn(`⚠️ Warning: Failed to automatically set public read access. Ensure publicAccessPrevention is not enforced or configure the bucket policy manually.`);
  }

  console.log(`Configuring CORS policy on bucket gs://${bucketName} for Looker origin...`);
  const corsPath = path.join(__dirname, '..', '..', 'gcs-cors.json');
  const corsConfig = [
    {
      "origin": ["*"],
      "method": ["GET", "OPTIONS", "HEAD"],
      "responseHeader": ["Content-Type", "x-goog-meta-hash"],
      "maxAgeSeconds": 3600
    }
  ];
  fs.writeFileSync(corsPath, JSON.stringify(corsConfig, null, 2), 'utf8');
  try {
    execFileSync('gcloud', ['storage', 'buckets', 'update', `gs://${bucketName}`, `--cors-file=${corsPath}`, `--project=${config.gcp_project_id}`], { stdio: 'ignore' });
    console.log(`✅ CORS policy configured successfully.`);
  } catch (corsErr) {
    console.warn(`⚠️ Warning: Failed to set CORS policy automatically: ${corsErr.message}`);
  } finally {
    if (fs.existsSync(corsPath)) {
      fs.unlinkSync(corsPath);
    }
  }

  const publishMaps = process.env.PUBLISH_SOURCE_MAPS === 'true' || config.publish_source_maps === true || process.argv.includes('--upload-source-maps');

  if (publishMaps) {
    console.log(`Uploading extension assets (including source maps) to gs://${bucketName}...`);
  } else {
    console.log(`Uploading extension assets (excluding .map files by default) to gs://${bucketName}...`);
  }

  const distDir = path.join(__dirname, '..', '..', 'extension', 'dist');
  const uploadFiles = fs.existsSync(distDir)
    ? fs.readdirSync(distDir)
        .filter(file => publishMaps || !file.endsWith('.map'))
        .map(file => path.join('extension', 'dist', file))
    : [];

  if (uploadFiles.length === 0) {
    console.error('❌ No extension assets found in extension/dist to upload.');
    process.exit(1);
  }

  try {
    try {
      execFileSync('gcloud', ['storage', 'cp', '-r', ...uploadFiles, `gs://${bucketName}/`, `--project=${config.gcp_project_id}`], { stdio: 'inherit' });
    } catch (gcloudErr) {
      console.log('⚠️ gcloud storage upload failed. Trying fallback to gsutil...');
      execFileSync('gsutil', ['cp', '-r', ...uploadFiles, `gs://${bucketName}/`], { stdio: 'inherit' });
    }
    console.log(`✅ Successfully uploaded extension assets to GCS.`);
  } catch (uploadErr) {
    console.error(`❌ Failed to upload extension assets to GCS: ${uploadErr.message}`);
    process.exit(1);
  }

  const publicUrl = `https://storage.googleapis.com/${bucketName}/`;
  console.log(`🌍 Extension assets publicly accessible at: ${publicUrl}`);
  return publicUrl;
}

function resolveAllowedInstances(instances, fallbackHost, fallbackPort) {
  const hostList = Array.isArray(instances) && instances.length > 0
    ? instances
    : [{ looker_host: fallbackHost, looker_port: fallbackPort }];

  const allowedSet = new Set();
  for (const item of hostList) {
    if (item && item.looker_host) {
      const cleanHost = item.looker_host.trim().toLowerCase();
      allowedSet.add(cleanHost);
      const port = String(item.looker_port || '443').trim();
      if (port && port !== '443' && port !== '80') {
        allowedSet.add(`${cleanHost}:${port}`);
      }
    }
  }
  return Array.from(allowedSet).join(',');
}

function resolveInstanceAuthModesEnv(instances, fallbackHost, fallbackPort, fallbackAuthMode) {
  const hostList = Array.isArray(instances) && instances.length > 0
    ? instances
    : [{ looker_host: fallbackHost, looker_port: fallbackPort, auth_mode: fallbackAuthMode }];

  const entries = [];
  for (const item of hostList) {
    if (item && item.looker_host) {
      const cleanHost = item.looker_host.trim().toLowerCase();
      const mode = item.auth_mode === 'oauth' ? 'oauth' : 'server_proxy';
      entries.push(`${cleanHost}=${mode}`);
      const port = String(item.looker_port || '443').trim();
      if (port && port !== '443' && port !== '80') {
        entries.push(`${cleanHost}:${port}=${mode}`);
      }
    }
  }
  return entries.join(';');
}

function syncBackendLockfile() {
  console.log('🔒 Synchronizing backend/package-lock.json for Cloud Functions deployment...');
  try {
    execFileSync('npm', ['--prefix', 'backend', 'install', '--package-lock-only', '--no-workspaces'], { stdio: 'inherit' });
  } catch (err) {
    console.warn(`⚠️ Warning: Failed to generate backend/package-lock.json: ${err.message}`);
  }
}

module.exports = {
  sanitizeHostForSecret,
  loadLocalBuildHash,
  resolveCanonicalGcfUrl,
  resolveGcfUrl,
  buildDedicatedServiceAccountEmail,
  discoverGcfServiceAccounts,
  checkSecretsExistInGCP,
  scanExistingResources,
  deployGCF,
  deployExtensionToGCS,
  resolveAllowedInstances,
  resolveInstanceAuthModesEnv,
  syncBackendLockfile
};
