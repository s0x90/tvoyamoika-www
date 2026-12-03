#!/usr/bin/env bash

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
site_domains=(tvoyamoika.ru www.tvoyamoika.ru)
production_project=tvoyamoika-www
production_repository=https://github.com/s0x90/tvoyamoika-www.git
production_ssh_repository=git@github.com:s0x90/tvoyamoika-www.git
release_install_contract=1
deployment_directory=data/deploy
deployment_state=$deployment_directory/last-good
pending_deploy=$deployment_directory/pending
unset production_settings_file

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

bootstrap_release_keyring() {
    [[ -n ${HOME:-} ]] || return 1
    printf '%s\n' "$HOME/.config/tvoyamoika/release-gnupg"
}

verify_release_tag() (
    local keyring status
    if [[ -z ${GNUPGHOME:-} ]] && keyring=$(bootstrap_release_keyring) && [[ -d $keyring ]]; then
        export GNUPGHOME="$keyring"
    else
        keyring=
    fi
    if git -c gpg.minTrustLevel=fully verify-tag "$1"; then
        return 0
    else
        status=$?
    fi
    if [[ -n $keyring ]]; then
        printf 'Verification used bootstrap OpenPGP keyring %s. Set GNUPGHOME to select another configured trusted OpenPGP keyring.\n' "$keyring" >&2
    fi
    return "$status"
)

bootstrap_git() {
    git -c protocol.ssh.allow=never \
        -c "url.$production_repository.insteadOf=$production_repository" \
        -c "url.$production_repository.insteadOf=${production_repository%.git}" \
        -c "url.$production_repository.insteadOf=$production_ssh_repository" "$@"
}

production_site_domain() {
    local env_file=${1:-.env}
    if [[ -f $env_file ]]; then
        sed -n 's/^TVOYAMOIKA_SITE_DOMAIN=//p' "$env_file"
    fi
}

select_site_domains() {
    local domain=${1:-} label='[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
    [[ -n $domain ]] || return 0
    [[ ${#domain} -le 253 && $domain =~ ^($label\.)+$label$ && ${domain##*.} =~ [a-z] ]] \
        || die 'Enter a DNS hostname, such as tvoyamoika.ru.'
    if [[ $domain != "${site_domains[0]}" ]]; then
        site_domains=("$domain")
    fi
}

# Publish an entire private env file at once, even when two invocations race.
create_env() (
    umask 077
    target=$1
    [[ ! -e $target || -f $target ]] || die "$target is not a regular file."
    staged=$(mktemp "${target}.XXXXXX") || die "Could not stage $target."
    trap 'rm -f -- "$staged"' EXIT
    cat > "$staged" || die "Could not write $target."
    if ln -- "$staged" "$target" 2>/dev/null; then
        printf 'Created %s\n' "$target"
    elif [[ ! -f $target ]]; then
        die "Could not create $target"
    fi
)

compose_for() (
    project=$1 env_file=$2 override=$3 image=$4
    shift 4
    unset PORT ADMIN_USER ADMIN_PASSWORD SECURE_COOKIES TRUSTED_PROXY_ADDRESSES \
        COMPOSE_PROJECT_NAME COMPOSE_PROFILES COMPOSE_REMOVE_ORPHANS COMPOSE_IGNORE_ORPHANS \
        COMPOSE_ENV_FILES COMPOSE_DISABLE_ENV_FILE
    if [[ -n ${production_settings_file:-} ]]; then
        # NUL delimiters preserve quotes, dollars and spaces in the running credentials.
        { IFS= read -r -d '' ADMIN_USER && IFS= read -r -d '' ADMIN_PASSWORD; } < "$production_settings_file" \
            || die 'Could not load the previous web settings.'
        export ADMIN_USER ADMIN_PASSWORD
    fi
    export TVOYAMOIKA_DEPLOY_IMAGE="$image"
    exec docker compose -p "$project" --env-file "$env_file" -f compose.yaml -f "$override" "$@"
)

production() {
    local image=$1
    shift
    compose_for "$production_project" .env compose.production.yaml "$image" "$@"
}

require_local_docker() {
    local endpoint=${DOCKER_HOST:-} context
    if [[ -n ${DOCKER_CONTEXT:-} || -z $endpoint ]]; then
        context=$(docker context show) || die 'Could not identify the Docker context.'
        endpoint=$(docker context inspect "$context" --format '{{.Endpoints.docker.Host}}') \
            || die 'Could not identify the Docker endpoint.'
    fi
    [[ $endpoint == unix:///* && -S ${endpoint#unix://} ]] || die 'Select a local Unix-socket Docker endpoint.'
    export DOCKER_HOST="$endpoint"
    unset DOCKER_CONTEXT
}

lock_deploy() {
    require_local_docker
    local lock="/var/lock/$production_project.deploy.lock"
    exec 9>> "$lock" || die "Cannot open the deployment lock $lock."
    flock -n 9 || die 'Another install or update is running on this host.'
}

production_port() {
    local port
    port=$(production '' config --environment | sed -n 's/^PORT=//p') || die 'Could not read the production Compose environment.'
    [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) \
        || die 'Set PORT in .env to a TCP port from 1 to 65535.'
    printf '%s\n' "$port"
}

web_container() {
    local container
    container=$(production '' ps --all --quiet web) || die 'Could not find the production web container.'
    [[ $container != *$'\n'* ]] || die 'Expected one web container for the production project.'
    printf '%s\n' "$container"
}

check_installed_port() {
    local port=$1 old=$2 bound
    if [[ -f $deployment_state ]]; then
        read -r bound _ < "$deployment_state"
        [[ $port == "$bound" ]] || die "Last successful deployment uses port $bound. Restore PORT=$bound in .env."
    fi
    if [[ -n $old ]]; then
        if [[ $(docker inspect --format '{{.HostConfig.NetworkMode}}' "$old") == host ]]; then
            bound=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$old" | sed -n 's/^PORT=//p')
        else
            bound=$(docker inspect --format '{{with index .HostConfig.PortBindings "3000/tcp"}}{{(index . 0).HostPort}}{{end}}' "$old")
        fi
        [[ $port == "$bound" ]] || die "Existing deployment uses port $bound. Restore PORT=$bound in .env before deploying."
    fi
}

healthy_web() {
    local port=$1
    [[ $(curl --fail --silent --show-error --noproxy '*' --max-time 5 \
        "http://127.0.0.1:$port/healthz") == '{"status":"ok"}' ]]
}

start_web() {
    local image=$1 port=$2
    production "$image" up -d --no-build --pull never --wait --wait-timeout 90 && healthy_web "$port"
}

check_candidate() {
    local image=$1
    production "$image" run --rm --no-deps -T --entrypoint node -e PORT=0 -e DB_PATH=:memory: web \
        --disable-warning=ExperimentalWarning --input-type=module -e '
        import { once } from "node:events"
        const deadline = setTimeout(() => process.exit(1), 15000)
        const { server } = await import("./server/index.js")
        try {
            if (!server.listening) await once(server, "listening")
            const response = await fetch(`http://127.0.0.1:${server.address().port}/healthz`, {
                signal: AbortSignal.timeout(5000),
            })
            if (!response.ok || (await response.json()).status !== "ok") throw new Error("Candidate failed readiness")
        } finally {
            server.close()
            clearTimeout(deadline)
        }
    '
}

schema_version() {
    local image=$1
    production "$image" run --rm --no-deps -T --entrypoint node web --disable-warning=ExperimentalWarning -e '
        const { DatabaseSync } = require("node:sqlite")
        const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true, timeout: 5000 })
        console.log(db.prepare("PRAGMA user_version").get().user_version)
        db.close()
    '
}

backup_web() (
    umask 077
    image=$1
    mkdir -p -- "$deployment_directory" || die 'Could not prepare the recovery directory.'
    folder=$(mktemp -d "$deployment_directory/recovery.XXXXXXXX") || die 'Could not stage a SQLite snapshot.'
    staged=$folder/content.sqlite.tmp
    trap 'if [[ -e $staged ]]; then rm -f -- "$staged" "$folder/image" "$folder/settings"; fi; rmdir -- "$folder" 2>/dev/null || true' EXIT
    if ! production "$image" exec -T web node --disable-warning=ExperimentalWarning server/backup.js > "$staged" \
        || [[ ! -s $staged ]]; then
        die 'Could not take a verified SQLite snapshot. The deployment has not been replaced.'
    fi
    production "$image" exec -T web node -e '
        process.stdout.write(`${process.env.ADMIN_USER ?? ""}\0${process.env.ADMIN_PASSWORD ?? ""}\0`)
    ' > "$folder/settings" || die 'Could not save the previous web settings.'
    printf '%s\n' "$image" > "$folder/image" || die 'Could not record the recovery image.'
    mv -- "$staged" "$folder/content.sqlite" || die 'Could not finalize the SQLite snapshot.'
    printf '%s\n' "$folder/content.sqlite"
)

record_state() (
    umask 077
    target=$1
    payload=$2
    mkdir -p -- "$deployment_directory" || die 'Could not prepare the deployment state directory.'
    staged=$(mktemp "$target.XXXXXXXX") || die "Could not stage $target."
    trap 'rm -f -- "$staged"' EXIT
    printf '%s\n' "$payload" > "$staged" || die "Could not write $target."
    mv -- "$staged" "$target" || die "Could not save $target."
)

record_deployed() {
    local port=$1 image=$2 config=$3
    [[ $config =~ ^[0-9a-f]{64}$ ]] || die 'Could not identify the deployed Compose configuration.'
    record_state "$deployment_state" "$port $image $config"
}

load_pending() {
    local port=$1
    read -r recovery_port recovery_image recovery_config recovery_schema recovery_backup recovery_candidate recovery_candidate_config < "$pending_deploy" \
        || die "Could not read $pending_deploy."
    [[ $recovery_port == "$port" ]] || die "Pending deployment uses port $recovery_port. Restore that PORT in .env."
    [[ $recovery_image =~ ^sha256:[0-9a-f]{64}$ && $recovery_candidate =~ ^sha256:[0-9a-f]{64}$ \
        && $recovery_config =~ ^[0-9a-f]{64}$ && $recovery_candidate_config =~ ^[0-9a-f]{64}$ && $recovery_schema =~ ^[0-9]+$ \
        && $recovery_backup == "$deployment_directory"/recovery.*/content.sqlite && -s $recovery_backup \
        && -s ${recovery_backup%/*}/settings ]] \
        || die "Recovery metadata in $pending_deploy is incomplete. See README.md."
}

recover_pending() {
    local port=$1 current_schema active active_image active_config production_settings_file
    load_pending "$port"
    production_settings_file=${recovery_backup%/*}/settings
    active=$(web_container)
    if [[ -n $active ]] && healthy_web "$port"; then
        active_image=$(docker inspect --format '{{.Image}}' "$active")
        active_config=$(web_config_hash "$active")
        if [[ ( $active_image == "$recovery_image" && $active_config == "$recovery_config" ) \
            || ( $active_image == "$recovery_candidate" && $active_config == "$recovery_candidate_config" \
                && -f $deployment_state && $(cat -- "$deployment_state") == "$port $recovery_candidate $recovery_candidate_config" ) ]]; then
            rm -- "$pending_deploy"
            return
        fi
    fi

    # Stop the candidate before reading the catalog so migrations cannot race the check.
    if production "$recovery_image" stop web; then
        current_schema=$(schema_version "$recovery_image") || current_schema=''
        if [[ $current_schema == "$recovery_schema" ]] && start_web "$recovery_image" "$port"; then
            record_deployed "$port" "$recovery_image" "$(web_config_hash "$(web_container)")"
            rm -- "$pending_deploy"
            printf 'Restored the previous image %s\n' "$recovery_image" >&2
            return
        fi
        production "$recovery_image" stop web || true
    fi
    die "Automatic recovery could not safely restore $recovery_image. SQLite snapshot: $recovery_backup. See README.md."
}

reconcile_deployment() {
    local port=$1
    if [[ -f $pending_deploy ]]; then
        recover_pending "$port"
        die 'Recovered an interrupted deployment. Rerun the command to deploy the requested revision.'
    fi
}

restore_snapshot() {
    local port production_settings_file
    [[ -f $pending_deploy ]] || die 'There is no pending deployment to restore.'
    port=$(production_port)
    load_pending "$port"
    production_settings_file=${recovery_backup%/*}/settings
    docker image inspect "$recovery_image" >/dev/null || die 'The recovery image is unavailable.'
    production "$recovery_image" stop web
    production "$recovery_image" run --rm --no-deps -T --entrypoint sh \
        -e "RECOVERY_SCHEMA=$recovery_schema" web -eu -c '
        umask 077
        staged=$(mktemp "$DB_PATH.restore.XXXXXXXX")
        trap '\''rm -f -- "$staged"'\'' EXIT
        cat > "$staged"
        node --disable-warning=ExperimentalWarning -e '\''
            const { DatabaseSync } = require("node:sqlite")
            const db = new DatabaseSync(process.argv[1], { readOnly: true })
            if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
                String(db.prepare("PRAGMA user_version").get().user_version) !== process.env.RECOVERY_SCHEMA) {
                throw new Error("Invalid recovery snapshot")
            }
            db.close()
        '\'' "$staged"
        preserved=$(mktemp -d "$DB_PATH.failed.XXXXXXXX")
        for file in "$DB_PATH" "$DB_PATH-wal" "$DB_PATH-shm"; do
            if [ -e "$file" ]; then cp -p -- "$file" "$preserved/"; fi
        done
        printf "Previous catalog files preserved in %s\n" "$preserved"
        rm -f -- "$DB_PATH-wal" "$DB_PATH-shm"
        mv -f -- "$staged" "$DB_PATH"
    ' < "$recovery_backup"
    start_web "$recovery_image" "$port" || die 'Snapshot restored but the recovery image is unhealthy. Inspect production logs.'
    record_deployed "$port" "$recovery_image" "$(web_config_hash "$(web_container)")"
    rm -- "$pending_deploy"
    printf 'Recovered the catalog and web service on port %s\n' "$port"
}

web_config_hash() {
    docker inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$1"
}

pull_release_image() {
    local release=$1 revision=$2 ref metadata image_id image_revision image_release
    ref="ghcr.io/s0x90/$production_project:$release"
    docker pull --platform linux/amd64 "$ref" >&2 || die "Could not pull $ref."
    metadata=$(docker image inspect --format '{{.Id}} {{index .Config.Labels "org.opencontainers.image.revision"}} {{index .Config.Labels "org.opencontainers.image.version"}}' "$ref") \
        || die "Could not inspect $ref."
    read -r image_id image_revision image_release <<< "$metadata"
    [[ $image_id =~ ^sha256:[0-9a-f]{64}$ && $image_revision == "$revision" && $image_release == "$release" ]] \
        || die "$ref does not match the signed release commit $revision."
    printf '%s\n' "$image_id"
}

deploy_web() (
    port=$1
    revision=$2
    old=$3
    image=${4:-}
    replacing=false
    reconcile_deployment "$port"

    if [[ -z $image ]]; then
        image="$production_project:$revision"
        if ! docker image inspect "$image" >/dev/null 2>&1; then
            production "$image" build web || die "Could not build revision $revision."
        fi
    fi
    image_id=$(docker image inspect --format '{{.Id}}' "$image") || die "Could not identify the image for $revision."
    desired_config=$(production "$image" config --hash web) || die 'Could not read the candidate Compose configuration hash.'
    desired_config=${desired_config#web }
    [[ $desired_config =~ ^[0-9a-f]{64}$ ]] || die 'Compose returned an invalid configuration hash.'
    if [[ -n $old ]] && healthy_web "$port" && [[ $(docker inspect --format '{{.State.Health.Status}}' "$old") == healthy ]]; then
        old_image=$(docker inspect --format '{{.Image}}' "$old") || die 'Could not identify the live web image.'
        live_config=$(web_config_hash "$old") || die 'Could not read the live Compose configuration hash.'
        if [[ $old_image == "$image_id" && $desired_config == "$live_config" ]]; then
            record_deployed "$port" "$image_id" "$live_config"
            printf 'Revision %s is already healthy on port %s\n' "$revision" "$port"
            return
        fi
        check_candidate "$image" || die "Revision $revision failed its startup check. The running service was kept."
        old_schema=$(schema_version "$old_image") || die 'Could not read the current SQLite schema version.'
        [[ $old_schema =~ ^[0-9]+$ ]] || die 'Could not read the current SQLite schema version.'
        backup=$(backup_web "$old_image") || exit 1
        record_deployed "$port" "$old_image" "$live_config"
        record_state "$pending_deploy" "$port $old_image $live_config $old_schema $backup $image_id $desired_config"
        printf 'Recovery image %s and verified SQLite snapshot %s\n' "$old_image" "$backup"
    elif [[ -f $deployment_state ]]; then
        read -r previous_port previous_image _ < "$deployment_state" || die 'Could not read the last successful deployment.'
        [[ $previous_port == "$port" && $previous_image =~ ^sha256:[0-9a-f]{64}$ ]] \
            || die 'Last successful deployment metadata is invalid.'
        if start_web "$previous_image" "$port"; then
            die 'Restarted the last successful deployment. Rerun the command to deploy the requested revision.'
        fi
        die 'The last deployed service is unavailable. Inspect production logs before deploying.'
    else
        check_candidate "$image" || die "Revision $revision failed its startup check."
    fi

    finish_deploy() {
        if $replacing; then
            trap '' INT TERM
            if [[ -f $pending_deploy ]]; then recover_pending "$port"; else production "$image" stop web || true; fi
        fi
    }
    trap finish_deploy EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    replacing=true
    if ! start_web "$image" "$port"; then
        production "$image" ps >&2 || true
        die "Revision $revision failed readiness. Check the production web logs."
    fi
    trap '' INT TERM
    record_deployed "$port" "$image_id" "$desired_config"
    rm -f -- "$pending_deploy"
    replacing=false
    printf 'Web service is ready on 127.0.0.1:%s\n' "$port"
)
