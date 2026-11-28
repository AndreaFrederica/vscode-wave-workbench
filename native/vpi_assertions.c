// SPDX-License-Identifier: MPL-2.0

#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <vpi_user.h>
#include <sv_vpi_user.h>

struct assertion {
    char *path;
    char *file;
    int line;
    int column;
    struct assertion *next;
};

static FILE *timeline;
static const char *scope;
static struct assertion *assertions;
static uint64_t starts, results, invalid_attempts;
static unsigned total, missing_result_callbacks, missing_vacuous, missing_disabled;

static void json_string(const char *str) {
    fputc('"', timeline);
    for (const unsigned char *p = (const unsigned char *)str; *p; p++) {
        if (*p == '"' || *p == '\\') fputc('\\', timeline);
        if (*p < 32) fprintf(timeline, "\\u%04x", (unsigned)*p);
        else fputc(*p, timeline);
    }
    fputc('"', timeline);
}

static uint64_t ticks(p_vpi_time time) {
    return ((uint64_t)time->high << 32) | time->low;
}

static PLI_INT32 record_result(PLI_INT32 reason, p_vpi_time now,
                               vpiHandle object, p_vpi_attempt_info attempt,
                               PLI_BYTE8 *user) {
    (void)object;
    if (reason == cbAssertionStart) {
        starts++;
        return 0;
    }
    if (!now || now->type != vpiSimTime || !attempt ||
        attempt->attemptStartTime.type != vpiSimTime ||
        ticks(&attempt->attemptStartTime) > ticks(now)) {
        invalid_attempts++;
        return 0;
    }
    const char *result = "pass";
    switch (reason) {
        case cbAssertionFailure: result = "fail"; break;
        case cbAssertionVacuousSuccess: result = "vacuous"; break;
        case cbAssertionDisabledEvaluation: result = "disabled"; break;
    }
    struct assertion *entry = (struct assertion *)user;
    fputs("{\"kind\":\"assertion\",\"path\":", timeline);
    json_string(entry->path);
    fprintf(timeline, ",\"attempt\":\"vpi:%" PRIu64 "\",\"tick\":\"%" PRIu64
        "\",\"endTick\":\"%" PRIu64 "\",\"result\":\"%s\"",
        ++results, ticks(&attempt->attemptStartTime), ticks(now), result);
    if (entry->file && entry->line > 0) {
        fputs(",\"source\":{\"file\":", timeline);
        json_string(entry->file);
        fprintf(timeline, ",\"line\":%d", entry->line);
        if (entry->column > 0) fprintf(timeline, ",\"column\":%d", entry->column);
        fputc('}', timeline);
    }
    fputs("}\n", timeline);
    return 0;
}

static int observe(vpiHandle object, int reason, struct assertion *entry) {
    return vpi_register_assertion_cb(object, reason, record_result, (PLI_BYTE8 *)entry) != NULL;
}

static PLI_INT32 register_assertions(p_cb_data callback) {
    (void)callback;
    vpiHandle iterator = vpi_iterate(vpiAssertion, NULL), object;
    if (!iterator) return 0;
    const size_t scope_len = scope ? strlen(scope) : 0;
    while ((object = vpi_scan(iterator))) {
        const char *name = vpi_get_str(vpiFullName, object);
        if (!name || (scope_len && (strncmp(name, scope, scope_len) ||
                                    (name[scope_len] != '.' && name[scope_len] != '\0'))))
            continue;
        struct assertion *entry = calloc(1, sizeof(*entry));
        if (!entry || !(entry->path = strdup(name))) {
            free(entry);
            missing_result_callbacks++;
            continue;
        }
        s_vpi_assertion_info info = {0};
        if (vpi_get_assertion_info(object, &info)) {
            if (info.sourceInfo.fileName) entry->file = strdup(info.sourceInfo.fileName);
            entry->line = info.sourceInfo.startLine;
            entry->column = info.sourceInfo.startColumn;
        }
        entry->next = assertions;
        assertions = entry;
        total++;
        int complete = observe(object, cbAssertionStart, entry);
        complete &= observe(object, cbAssertionSuccess, entry);
        complete &= observe(object, cbAssertionFailure, entry);
        if (!complete) missing_result_callbacks++;
        if (!observe(object, cbAssertionVacuousSuccess, entry)) missing_vacuous++;
        if (!observe(object, cbAssertionDisabledEvaluation, entry)) missing_disabled++;
    }
    return 0;
}

static PLI_INT32 finish_timeline(p_cb_data callback) {
    (void)callback;
    fprintf(timeline, "{\"format\":\"wave-workbench-vpi-sva-end\",\"assertions\":%u,"
        "\"starts\":%" PRIu64 ",\"results\":%" PRIu64 ",\"invalidAttempts\":%" PRIu64
        ",\"missingResultCallbacks\":%u,\"missingVacuousCallbacks\":%u,"
        "\"missingDisabledCallbacks\":%u}\n",
        total, starts, results, invalid_attempts, missing_result_callbacks,
        missing_vacuous, missing_disabled);
    const int failed = ferror(timeline);
    if (fclose(timeline) || failed) vpi_printf("Wave Workbench: could not complete SVA recording.\n");
    timeline = NULL;
    while (assertions) {
        struct assertion *entry = assertions;
        assertions = entry->next;
        free(entry->path);
        free(entry->file);
        free(entry);
    }
    return 0;
}

void wave_workbench_register_assertions(void) {
    s_vpi_vlog_info info;
    if (timeline || !vpi_get_vlog_info(&info)) return;
    const char *output = NULL;
    const char output_arg[] = "+wave_sva=";
    const char scope_arg[] = "+wave_sva_scope=";
    for (int i = 0; i < info.argc; i++) {
        if (!strncmp(info.argv[i], output_arg, sizeof(output_arg) - 1))
            output = info.argv[i] + sizeof(output_arg) - 1;
        if (!strncmp(info.argv[i], scope_arg, sizeof(scope_arg) - 1))
            scope = info.argv[i] + sizeof(scope_arg) - 1;
    }
    if (!output || !*output) return;
    timeline = fopen(output, "wx");
    if (!timeline) {
        vpi_printf("Wave Workbench: could not create SVA recording %s.\n", output);
        return;
    }
    const int exponent = vpi_get(vpiTimePrecision, NULL);
    if (exponent < -15 || exponent > 0) {
        vpi_printf("Wave Workbench: unsupported SVA time precision %d.\n", exponent);
        fclose(timeline);
        timeline = NULL;
        return;
    }
    uint64_t scale_fs = 1;
    for (int i = -15; i < exponent; i++) scale_fs *= 10;
    fprintf(timeline, "{\"format\":\"wave-workbench-vpi-sva\",\"version\":1,"
        "\"scaleFs\":\"%" PRIu64 "\",\"scope\":", scale_fs);
    json_string(scope ? scope : "");
    fputs("}\n", timeline);
    fflush(timeline);
    s_cb_data ready = { .reason = cbAssertionSysInitialized, .cb_rtn = register_assertions };
    s_cb_data finish = { .reason = cbEndOfSimulation, .cb_rtn = finish_timeline };
    if (!vpi_register_cb(&finish) || !vpi_register_cb(&ready))
        vpi_printf("Wave Workbench: could not register SVA lifecycle callbacks.\n");
}
