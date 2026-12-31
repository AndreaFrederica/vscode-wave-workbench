// SPDX-License-Identifier: MPL-2.0

#define _POSIX_C_SOURCE 200809L
#include "sv_vpi_user.h"
#include "vcs_pli_execution.h"

#include <ctype.h>
#include <errno.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

#ifdef WAVE_WORKBENCH_VCS_PROBES
#include "svdpi.h"
#endif

enum {
    MAX_WATCHES = 4096, MAX_PACKED_WIDTH = 4096, MAX_PACKED_DIMENSIONS = 8,
    MAX_STATEMENT_SCOPES = 16, MAX_STATEMENTS = 8192, MAX_STATEMENT_DEPTH = 64,
    MAX_INTERFACE_ACCESSES = 32,
};

struct PackedRange {
    int left;
    int right;
};

struct WatchedDriverBit;
struct WatchedDelayedSwitch;

struct Watch {
    const char *path;
    const char *signal;
    int width;
    int break_on_change;
    int sample_on_change;
    int reports_changes;
    int has_shape;
    int is_signed;
    uint64_t driver_value_tick;
    char driver_value;
    struct WatchedDriverBit *driver_bits;
    int driver_mask_reported;
    int driver_sample_pending;
    size_t dimension_count;
    struct PackedRange dimensions[MAX_PACKED_DIMENSIONS];
    size_t unpacked_count;
    int unpacked_two_state;
    struct PackedRange unpacked_ranges[MAX_PACKED_DIMENSIONS];
    vpiHandle object;
    s_vpi_time time;
    s_vpi_value value;
#ifdef WAVE_WORKBENCH_VCS_PROBES
    uint64_t last_change_tick;
    uint64_t last_change;
    uint64_t prior_change;
    char last_bits[MAX_PACKED_WIDTH + 1];
#endif
};

struct WatchedDriverBit {
    struct Watch *watch;
    vpiHandle net;
    uint64_t net_change_tick;
    char value;
    int registered;
    int forced;
    int pending;
    int switch_network;
    char *settled_drivers;
    char **slot_drivers;
    size_t slot_driver_count;
    struct WatchedDelayedSwitch *delayed_switches;
};

// cbForce/cbRelease can name the whole net even for a bit select. Accept
// the range only from the immediately corresponding statement callback.
static struct {
    const struct Watch *watch;
    int reason;
    int first, last;
    uint64_t time, ordinal;
    int value_changed;
} pending_driver_override;

struct SwitchDelays;

struct SwitchDelayOperand {
    const struct SwitchDelays *delays;
    vpiHandle expression;
    uint64_t ticks;
    int dynamic;
    int valid;
};

struct SwitchDelays {
    struct SwitchDelayOperand operand[2];
    uint64_t module_ticks_per_unit;
    int precision;
};

enum SwitchConduction {
    SWITCH_UNOBSERVED = -1,
    SWITCH_OPEN,
    SWITCH_CLOSED,
    SWITCH_INDETERMINATE,
};

struct WatchedDelayedSwitch {
    struct WatchedDelayedSwitch *next;
    struct WatchedDriverBit *bit;
    char name[4097];
    struct SwitchDelays delays;
    int delay_unavailable;
    int active_high;
    enum SwitchConduction conduction;
    enum SwitchConduction prior_conduction;
    enum SwitchConduction requested;
    int deadline_collision;
    uint64_t effective_tick;
    uint64_t due;
    vpiHandle primitive;
    vpiHandle timer;
    s_vpi_time delay_time;
};

struct IndexedOverride {
    int32_t base;
    int width;
    int direction;
    size_t prefix_count;
    int32_t prefix[MAX_PACKED_DIMENSIONS - 1];
};

struct Statement {
    const char *scope;
    char *file;
    int line;
    size_t id;
    const struct Watch *watch;
    size_t selection_depth;
    int whole_width;
    int lhs_unavailable;
    int ambiguous_site;
    int blocking;
    int override_type;
    struct IndexedOverride indexed_override;
};

static struct Watch watches[MAX_WATCHES];
static size_t watch_count;
static size_t reported_watch_count;
static struct Statement statements[MAX_STATEMENTS];
static size_t statement_count;
static const char *statement_scopes[MAX_STATEMENT_SCOPES];
static size_t statement_scope_count;
static FILE *recording;
static uint64_t ordinal;
static int failed;
static int ready;
static int live;
static int record_overrides;
static int record_drivers;
static int record_driver_changes;
static int pending_advance;
static int time_precision;
static int dpi_execution;
static int nba_execution;
static s_vpi_time zero_delay = { .type = vpiSimTime };

enum LivePhase { SLOT_COMPLETE, SLOT_ENTRY, SIGNAL_CHANGE };
static int write_snapshot_at(int done, enum LivePhase phase, uint64_t event_ordinal);
static void live_command_loop(enum LivePhase phase, uint64_t event_ordinal);

static void recording_failed(const char *message, const char *detail) {
    if (!failed) {
        vpi_printf("Wave Workbench VPI: %s %s\n", message, detail);
        if (live) {
            fprintf(stdout, "wave-workbench {\"error\":\"VCS VPI: %s\"}\n", message);
            fflush(stdout);
        }
    }
    failed = 1;
}

static uint64_t tick(void) {
    s_vpi_time time = { .type = vpiSimTime };
    vpi_get_time(NULL, &time);
    return ((uint64_t)time.high << 32) | (uint32_t)time.low;
}

#ifdef WAVE_WORKBENCH_VCS_PROBES
struct Probe {
    const char *site;
    const char *instance;
    const char *signal;
    const char *statement;
    const char *process;
    const char *kind;
};

static struct Probe probes[] = {
#include "wave_workbench_probes.h"
};
static const char *const probe_owners[sizeof(probes) / sizeof(*probes)] =
#ifdef WAVE_WORKBENCH_VCS_PROBE_OWNERS
    WAVE_WORKBENCH_VCS_PROBE_OWNERS;
#else
    { NULL };
#endif
struct ProbeTarget {
    const char *tag;
    int selected;
    int left;
    int right;
    int indexed_tags;
};
static const struct ProbeTarget probe_targets[sizeof(probes) / sizeof(*probes)] =
#ifdef WAVE_WORKBENCH_VCS_PROBE_TARGETS
    WAVE_WORKBENCH_VCS_PROBE_TARGETS;
#else
    { { 0 } };
#endif
static uint64_t pending_blocking[sizeof(probes) / sizeof(*probes)];
static int probe_layouts[sizeof(probes) / sizeof(*probes)][2];
#ifdef WAVE_WORKBENCH_VCS_PLI_SITES
struct PliSite {
    const char *file;
    int line;
};
static const struct PliSite pli_sites[] = WAVE_WORKBENCH_VCS_PLI_SITES;
_Static_assert(sizeof(pli_sites) / sizeof(*pli_sites) == sizeof(probes) / sizeof(*probes),
               "VCS PLI site table does not match the probe map");
static uint64_t pli_ticks[sizeof(probes) / sizeof(*probes)];
static char pli_values[sizeof(probes) / sizeof(*probes)][MAX_PACKED_WIDTH + 1];
#endif

struct FileRead {
    const struct Probe *probe;
    char site[129];
    int offset;
    int value;
};
static struct FileRead pending_reads[64];
static size_t pending_read_count;

static struct Probe *find_probe(const char *site) {
    if (!ready || failed || !dpi_execution) return NULL;
    const char *instance = svGetNameFromScope(svGetScope());
    if (!instance) {
        recording_failed("DPI scope unavailable for probe", site);
        return NULL;
    }
    for (size_t index = 0; index < sizeof(probes) / sizeof(*probes); ++index) {
        const char *owner = probe_owners[index] ? probe_owners[index] : probes[index].instance;
        if (!strcmp(probes[index].site, site) && !strcmp(owner, instance))
            return &probes[index];
    }
    return NULL;
}

enum SampleField { OPERAND_VALUES, GUARD_VALUES, GUARD_TICKS, GUARD_ORDINALS };

static int write_samples(FILE *stream, const char *operands, const char *field,
                         enum SampleField mode, int *format) {
    const char *name = operands;
    size_t count = 0;
    if (stream) fprintf(stream, ",\"%s\":{", field);
    while (*name) {
        const size_t name_len = strspn(name,
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_0123456789$");
        if ((!isalpha((unsigned char)*name) && *name != '_') ||
            !name_len || name_len > 64 || name[name_len] != '=' || count == 8)
            return 0;
        const char *value = name + name_len + 1;
        const size_t width = strspn(value, "01xzXZ");
        if (!width || width > MAX_PACKED_WIDTH) return 0;
        const char *end = value + width;
        const char *time = NULL;
        const char *sequence = NULL;
        size_t digits = 0;
        size_t sequence_digits = 0;
        if (mode != OPERAND_VALUES && *end == '@') {
            time = ++end;
            digits = strspn(time, "0123456789");
            if (!digits || digits > 20 || (digits > 1 && *time == '0')) return 0;
            end += digits;
            if (*end == '#') {
                sequence = ++end;
                sequence_digits = strspn(sequence, "0123456789");
                if (!sequence_digits || sequence_digits > 16 ||
                    (sequence_digits > 1 && *sequence == '0') ||
                    (sequence_digits == 16 && strncmp(sequence, "9007199254740991", 16) > 0))
                    return 0;
                end += sequence_digits;
            }
        }
        const int sample_format = sequence ? 2 : time ? 1 : 0;
        if ((*end && (*end != ',' || !end[1])) ||
            (count && sample_format != *format) ||
            (mode == GUARD_TICKS && !time) ||
            (mode == GUARD_ORDINALS && !sequence))
            return 0;
        *format = sample_format;
        if (stream && mode == GUARD_ORDINALS)
            fprintf(stream, "%s\"%.*s\":%.*s", count ? "," : "",
                    (int)name_len, name, (int)sequence_digits, sequence);
        else if (stream)
            fprintf(stream, "%s\"%.*s\":\"%.*s\"", count ? "," : "",
                    (int)name_len, name,
                    mode == GUARD_TICKS ? (int)digits : (int)width,
                    mode == GUARD_TICKS ? time : value);
        ++count;
        name = end + (*end ? 1 : 0);
    }
    if (stream) fputc('}', stream);
    return count != 0;
}

static int write_operand_values(FILE *stream, const char *operands, const char *field) {
    int timed = 0;
    return write_samples(stream, operands, field, OPERAND_VALUES, &timed);
}

static int write_guard_entries(FILE *stream, const char *guards) {
    int format = 0;
    return write_samples(stream, guards, "guardEntryValues", GUARD_VALUES, &format) &&
           (!stream || format < 1 ||
            write_samples(stream, guards, "guardEntryTicks", GUARD_TICKS, &format)) &&
           (!stream || format < 2 ||
            write_samples(stream, guards, "guardEntryNextOrdinals", GUARD_ORDINALS, &format));
}

static int write_probe(FILE *stream, const struct Probe *probe, const char *kind,
                       const char *value, uint64_t evaluation, const char *timing,
                       const int *range, const char *operands, const char *guards,
                       uint64_t time, int framed,
                       const struct WaveWorkbenchPliStep *steps, size_t count,
                       const int *attempted_range, uint64_t value_change) {
    fprintf(stream, "%s{\"tick\":\"%" PRIu64 "\",\"ordinal\":%" PRIu64
            ",\"kind\":\"%s\",\"instance\":\"%s\",\"processId\":\"%s\"",
            framed ? "wave-workbench {\"execution\":" : "",
            time, ordinal, kind, probe->instance, probe->process);
    if (*probe->statement) fprintf(stream, ",\"statementId\":\"%s\"", probe->statement);
    if (*probe->signal)
        fprintf(stream, ",\"signal\":\"%s\",\"writeKind\":\"%s\"",
                probe->signal, probe->kind);
    const struct ProbeTarget *target = &probe_targets[probe - probes];
    if (range)
        fprintf(stream, ",\"targetRange\":[%d,%d]", range[0], range[1]);
    else if (target->selected == 1)
        fprintf(stream, ",\"targetRange\":[%d,%d]", target->left, target->right);
    if (attempted_range)
        fprintf(stream, ",\"attemptedTargetRange\":[%d,%d]",
                attempted_range[0], attempted_range[1]);
    if (value) fprintf(stream, ",\"value\":\"%s\"", value);
    if (evaluation) {
        const char *field = !strcmp(kind, "nba-tag-observed") ? "taggedEvaluationOrdinal" : "evaluationOrdinal";
        fprintf(stream, ",\"%s\":%" PRIu64, field, evaluation - 1);
    }
    if (value_change) fprintf(stream, ",\"valueChangeOrdinal\":%" PRIu64, value_change - 1);
    if (timing) fprintf(stream, ",\"timing\":\"%s\"", timing);
    if (timing && target->selected) {
        const int *layout = probe_layouts[probe - probes];
        fprintf(stream, ",\"targetPackedRange\":[%d,%d]", layout[0], layout[1]);
    }
    if (operands && !write_operand_values(stream, operands, "operandValues")) return 0;
    if (guards && !write_guard_entries(stream, guards)) return 0;
    if (count) {
        fputs(",\"externalSteps\":[", stream);
        for (size_t index = 0; index < count; ++index) {
            const struct WaveWorkbenchPliStep *step = &steps[index];
            fprintf(stream, "%s{\"statementId\":\"%s\",\"operation\":\"%s\"",
                    index ? "," : "", step->statement, step->operation);
            if (step->value) fprintf(stream, ",\"value\":\"%s\"", step->value);
            fputc('}', stream);
        }
        fputc(']', stream);
    } else if (!strcmp(kind, "assignment-evaluated") && pending_read_count) {
        const struct FileRead *read = &pending_reads[pending_read_count - 1];
        if (read->probe == probe && *read->site) {
            fprintf(stream, ",\"externalSteps\":[{\"statementId\":\"%s\",\"operation\":\"$fgetc at byte %d%s\"",
                    read->site, read->offset, read->value < 0 ? " (EOF)" : "");
            if (read->value >= 0) {
                fputs(",\"value\":\"", stream);
                for (int bit = 7; bit >= 0; --bit) fputc('0' + ((read->value >> bit) & 1), stream);
                fputc('"', stream);
            }
            fputs("}]", stream);
        }
    }
    fprintf(stream, "}%s\n", framed ? "}" : "");
    return !ferror(stream);
}

static void emit_probe_with_steps(const struct Probe *probe, const char *kind, const char *value,
                          uint64_t evaluation, const char *timing, const int *range,
                          const char *operands, const char *guards,
                          const struct WaveWorkbenchPliStep *steps, size_t count,
                          const int *attempted_range, uint64_t value_change) {
    const uint64_t time = tick();
    if ((recording && !write_probe(recording, probe, kind, value, evaluation, timing, range, operands, guards, time, 0, steps, count, attempted_range, value_change)) ||
        (live && !write_probe(stdout, probe, kind, value, evaluation, timing, range, operands, guards, time, 1, steps, count, attempted_range, value_change)))
        recording_failed("cannot write DPI probe for", probe->instance);
    else
        ++ordinal;
}

static void emit_probe_at(const struct Probe *probe, const char *kind, const char *value,
                          uint64_t evaluation, const char *timing, const int *range,
                          const char *operands, const char *guards) {
    emit_probe_with_steps(probe, kind, value, evaluation, timing, range, operands, guards, NULL, 0, NULL, 0);
}

static void emit_probe(const struct Probe *probe, const char *kind, const char *value,
                       uint64_t evaluation, const char *timing) {
    emit_probe_at(probe, kind, value, evaluation, timing, NULL, NULL, NULL);
}

#ifdef WAVE_WORKBENCH_VCS_PLI_SITES
static size_t active_pli_site(const char *site) {
    const size_t count = sizeof(probes) / sizeof(*probes);
    if (!site || !ready || failed || !dpi_execution) return count;
    vpiHandle call = vpi_handle(vpiSysTfCall, NULL);
    if (!call) return count;
    vpiHandle scope = vpi_handle(vpiScope, call);
    for (size_t index = 0; scope && index < count; ++index) {
        if (strcmp(site, probes[index].site) || strcmp(probes[index].kind, "subroutineCall"))
            continue;
        const char *instance = vpi_get_str(vpiFullName, scope);
        if (!instance || strcmp(instance, probes[index].instance)) continue;
        const char *file = vpi_get_str(vpiFile, call);
        if (file && !strcmp(file, pli_sites[index].file) &&
            vpi_get(vpiLineNo, call) == pli_sites[index].line)
            return index;
    }
    return count;
}

static int pli_bits(const char *value) {
    return value && *value && strlen(value) <= MAX_PACKED_WIDTH &&
        !value[strspn(value, "01xzXZ")];
}

uint64_t wave_workbench_pli_evaluate(const char *site, const char *value,
                                     const char *operands,
                                     const struct WaveWorkbenchPliStep *steps,
                                     size_t count) {
    const size_t index = active_pli_site(site);
    if (index == sizeof(probes) / sizeof(*probes)) return 0;
    const struct Probe *probe = &probes[index];
    int valid = !pending_blocking[index] && pli_bits(value) && count <= 64 &&
        (!count || steps) && (!operands || write_operand_values(NULL, operands, "operandValues"));
    for (size_t step = 0; valid && step < count; ++step) {
        const struct WaveWorkbenchPliStep *entry = &steps[step];
        valid = entry->statement && *entry->statement && strlen(entry->statement) <= 128 &&
            !entry->statement[strspn(entry->statement,
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-")] &&
            entry->operation && *entry->operation && strlen(entry->operation) <= 128 &&
            (!entry->value || pli_bits(entry->value));
        for (const char *ch = entry->operation; valid && *ch; ++ch)
            if (*ch < 32 || *ch > 126 || *ch == '"' || *ch == '\\') valid = 0;
    }
    if (!valid) {
        recording_failed("invalid PLI evaluation for", probe->instance);
        return 0;
    }
    const uint64_t token = ordinal + 1;
    pending_blocking[index] = token;
    pli_ticks[index] = tick();
    strcpy(pli_values[index], value);
    emit_probe_with_steps(probe, "assignment-evaluated", value, 0, NULL,
                          NULL, operands, NULL, steps, count, NULL, 0);
    return token;
}

void wave_workbench_pli_complete(const char *site, uint64_t token, int succeeded) {
    if (!token || failed) return;
    const size_t index = active_pli_site(site);
    if (index == sizeof(probes) / sizeof(*probes) ||
        pending_blocking[index] != token || pli_ticks[index] != tick()) {
        recording_failed("unmatched synchronous PLI write for", site ? site : "");
        return;
    }
    const struct Probe *probe = &probes[index];
    char name[4096];
    const int length = snprintf(name, sizeof(name), "%s.%s", probe->instance, probe->signal);
    vpiHandle target = succeeded && length >= 0 && (size_t)length < sizeof(name)
        ? vpi_handle_by_name((char *)name, NULL) : NULL;
    s_vpi_value observed = { .format = vpiBinStrVal };
    if (target) vpi_get_value(target, &observed);
    const char *value = pli_bits(observed.value.str) ? observed.value.str : NULL;
    if (value && strlen(value) != strlen(pli_values[index])) value = NULL;
    for (size_t bit = 0; value && value[bit]; ++bit)
        if (tolower((unsigned char)value[bit]) != tolower((unsigned char)pli_values[index][bit]))
            value = NULL;
    emit_probe(probe, value ? "assignment-committed" : "assignment-unobserved",
               value, token, NULL);
    if (target) vpi_free_object(target);
    pending_blocking[index] = 0;
}
#endif

#ifdef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
static void record_modport_write(const struct Probe *probe, const char *value, svBit committed);
#endif

static void write_assignment(const char *site, const char *value, svBit committed,
                             const char *operands, const int *range,
                             const char *guards) {
    struct Probe *probe = find_probe(site);
    if (!probe) return;
#ifdef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
    if (probe_owners[probe - probes]) {
        record_modport_write(probe, value, committed);
        return;
    }
#endif
    const int blocking = !strcmp(probe->kind, "blocking");
    uint64_t *pending = &pending_blocking[probe - probes];
    if (!*value || strlen(value) > MAX_PACKED_WIDTH || value[strspn(value, "01xzXZ")] ||
        (committed && (!blocking || !*pending)) || (operands && !blocking) ||
        (!committed && blocking && *pending)) {
        recording_failed("invalid assignment probe sequence for", probe->instance);
        return;
    }
    if (committed) {
        // The VCS modport alias can propagate to physical storage after the statement returns.
        if (probe_owners[probe - probes])
            emit_probe(probe, "assignment-unobserved", NULL, *pending, NULL);
        else
            emit_probe_at(probe, "assignment-committed", value, *pending, NULL, range, NULL, NULL);
        *pending = 0;
    } else {
        if (blocking) *pending = ordinal + 1;
        emit_probe_at(probe, "assignment-evaluated", value, 0, NULL, range, operands, guards);
        if (pending_read_count && pending_reads[pending_read_count - 1].probe == probe)
            --pending_read_count;
    }
}

void wave_workbench_write(const char *site, const char *value, svBit committed) {
    write_assignment(site, value, committed, NULL, NULL, NULL);
}

static void write_blocking_index(const char *site, const char *value,
                                 const char *index, int low, int high,
                                 svBit committed, const char *operands,
                                 const char *guards) {
    const struct Probe *probe = find_probe(site);
    if (!probe) return;
    char *end;
    errno = 0;
    const long long selected = strtoll(index, &end, 10);
    const int unknown = index[0] && !index[1] && strchr("xXzZ", index[0]);
    if (probe_targets[probe - probes].selected != 2 ||
        strcmp(probe->kind, "blocking") ||
        low > high || (!unknown && (end == index || *end)) ||
        (!committed && (!value[0] || value[1] || !strchr("01xzXZ", value[0])))) {
        recording_failed("invalid blocking bit selection for", probe->signal);
        return;
    }
    const char *samples = *operands ? operands : NULL;
    if (unknown || errno == ERANGE || selected < low || selected > high) {
        if (!committed) {
            const uint64_t evaluation = ordinal + 1;
            emit_probe_at(probe, "assignment-evaluated", value, 0, NULL, NULL, samples, guards);
            emit_probe(probe, "assignment-no-target", NULL, evaluation, NULL);
        }
        return;
    }
    const int range[2] = { (int)selected, (int)selected };
    write_assignment(site, value, committed, samples, range, guards);
}

void wave_workbench_blocking_write_index(const char *site, const char *value,
                                         const char *index, int low, int high,
                                         svBit committed, const char *operands) {
    write_blocking_index(site, value, index, low, high, committed, operands, NULL);
}

void wave_workbench_blocking_evaluate_index_guarded(
    const char *site, const char *value, const char *index, int low, int high,
    const char *operands, const char *guards) {
    write_blocking_index(site, value, index, low, high, 0, operands, guards);
}

void wave_workbench_blocking_write_part(
    const char *site, const char *value, const char *index, int left, int right,
    svBit committed, const char *storage, const char *operands, const char *guards) {
    const struct Probe *probe = find_probe(site);
    if (!probe) return;
    const size_t slot = (size_t)(probe - probes);
    const struct ProbeTarget *selection = &probe_targets[slot];
    uint64_t *pending = &pending_blocking[slot];
    const size_t width = strspn(value, "01xzXZ");
    const int64_t low = left < right ? left : right;
    const int64_t high = left < right ? right : left;
    char *end;
    errno = 0;
    const int64_t base = strtoll(index, &end, 10);
    const int too_wide = errno == ERANGE;
    const int unknown = index[0] && !index[1] && strchr("xXzZ", index[0]);
    const int uncertain_layout = selection->selected == 3 && !strcmp(index, "?");
    const int fixed = selection->selected == 1;
    const int64_t delta = fixed ? (int64_t)selection->left - selection->right : selection->left;
    const int valid_layout = (fixed && base == selection->right && !unknown && !too_wide &&
        selection->left >= low && selection->left <= high && base >= low && base <= high &&
        (!delta || (delta < 0) == (left < right))) || selection->selected == 2 ||
        (selection->selected == 3 && right == 0 && left == selection->right - 1);
    if (!valid_layout || strcmp(probe->kind, "blocking") ||
        width != (size_t)llabs(delta) + 1 || value[width] ||
        width > MAX_PACKED_WIDTH ||
        (!uncertain_layout && !unknown && (end == index || *end))) {
        recording_failed("invalid blocking part selection for", probe->signal);
        return;
    }
    const char *samples = *operands ? operands : NULL;
    const char *entries = *guards ? guards : NULL;
    // Bound the base before computing the other endpoint.
    const int distant = too_wide || base < low - MAX_PACKED_WIDTH ||
                        base > high + MAX_PACKED_WIDTH;
    const int64_t other = distant ? base : base + delta;
    const int64_t first = base < other ? base : other;
    const int64_t last = base < other ? other : base;
    if (uncertain_layout || unknown || distant || first > high || last < low ||
        first < INT32_MIN || last > INT32_MAX) {
        if (!committed) {
            const uint64_t evaluation = ordinal + 1;
            emit_probe_at(probe, "assignment-evaluated", value, 0, NULL, NULL, samples, entries);
            emit_probe(probe, unknown || distant || first > high || last < low
                       ? "assignment-no-target" : "assignment-unobserved", NULL, evaluation, NULL);
        }
        return;
    }
    const int ascending = left <= right;
    const int64_t actual_first = first < low ? low : first;
    const int64_t actual_last = last > high ? high : last;
    const int attempted[2] = { (int)(ascending ? first : last),
                               (int)(ascending ? last : first) };
    const int actual[2] = { (int)(ascending ? actual_first : actual_last),
                            (int)(ascending ? actual_last : actual_first) };
    if (!committed) {
        write_assignment(site, value, 0, samples, attempted, entries);
        return;
    }
    if (!*pending) {
        recording_failed("blocking part write missing evaluation for", probe->signal);
        return;
    }
    const size_t written_width = (size_t)(actual_last - actual_first + 1);
    const size_t source_offset = (size_t)llabs((int64_t)actual[0] - attempted[0]);
    const size_t storage_offset = (size_t)llabs((int64_t)actual[0] - left);
    if (strlen(storage) == (size_t)(high - low + 1) &&
        !strncasecmp(storage + storage_offset, value + source_offset, written_width)) {
        char observed[MAX_PACKED_WIDTH + 1];
        memcpy(observed, storage + storage_offset, written_width);
        observed[written_width] = 0;
        probe_layouts[slot][0] = left;
        probe_layouts[slot][1] = right;
        emit_probe_with_steps(probe, "assignment-committed", observed, *pending,
                              "simulator-commit", actual, NULL, NULL, NULL, 0,
                              written_width != width ? attempted : NULL, 0);
    } else {
        emit_probe_at(probe, "assignment-unobserved", NULL, *pending,
                      NULL, attempted, NULL, NULL);
    }
    *pending = 0;
}

#ifdef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
enum { MAX_MODPORT_COMPONENTS = 64 };

struct ModportWrite {
    size_t probe;
    uint64_t evaluation;
    size_t width;
    int watch;
    size_t offset;
    uint64_t value_change;
    char value[MAX_PACKED_WIDTH + 1];
};

struct ModportTarget {
    int tracked;
    int uncertain;
    char prior[MAX_PACKED_WIDTH + 1];
    uint64_t deferred_tick;
    unsigned char deferred_values[MAX_PACKED_WIDTH];
};

static struct ModportWrite modport_writes[MAX_MODPORT_COMPONENTS];
static struct ModportTarget modport_targets[MAX_WATCHES];
static size_t modport_order[MAX_MODPORT_COMPONENTS];
static size_t modport_count;
static size_t modport_observed;
static int modport_active;
static int modport_deferred;
static int modport_read_only_pending;
static uint64_t modport_tick;
static size_t modport_covered;
static const size_t modport_widths[sizeof(probes) / sizeof(*probes)] =
    WAVE_WORKBENCH_VCS_MODPORT_WIDTHS;

static const char *packed_value(const struct Watch *watch);
static int index_value(vpiHandle object) {
    s_vpi_value value = { .format = vpiIntVal };
    vpi_get_value(object, &value);
    return value.value.integer;
}

static void arm_modport_write(struct ModportWrite *write) {
    const struct Probe *probe = &probes[write->probe];
    const struct ProbeTarget *selection = &probe_targets[write->probe];
    for (size_t index = 0; index < watch_count; ++index) {
        const struct Watch *watch = &watches[index];
        const size_t instance_length = (size_t)(watch->signal - watch->path - 1);
        if (strlen(probe->instance) != instance_length ||
            strncmp(watch->path, probe->instance, instance_length) ||
            strcmp(watch->signal, probe->signal))
            continue;
        struct ModportTarget *target = &modport_targets[index];
        if (!target->tracked) {
            const char *bits = packed_value(watch);
            if (!bits) return;
            strcpy(target->prior, bits);
            target->tracked = 1;
        }
        write->watch = (int)index;
        write->offset = SIZE_MAX;
        if (!selection->selected) {
            if (write->width != (size_t)watch->width) target->uncertain = 1;
            else write->offset = 0;
            return;
        }
        vpiHandle left = vpi_handle(vpiLeftRange, watch->object);
        vpiHandle right = vpi_handle(vpiRightRange, watch->object);
        const int64_t first = left ? index_value(left) : 0;
        const int64_t last = right ? index_value(right) : 0;
        if (left) vpi_free_object(left);
        if (right) vpi_free_object(right);
        const int direction = first <= last ? 1 : -1;
        const int64_t offset = ((int64_t)selection->left - first) * direction;
        const int64_t end = ((int64_t)selection->right - first) * direction;
        if (!left || !right || llabs(first - last) + 1 != watch->width ||
            offset < 0 || end < offset || end >= watch->width ||
            (size_t)(end - offset + 1) != write->width) {
            target->uncertain = 1;
            return;
        }
        write->offset = (size_t)offset;
        probe_layouts[write->probe][0] = (int)first;
        probe_layouts[write->probe][1] = (int)last;
        return;
    }
}

static unsigned char modport_value_mask(char bit) {
    switch (tolower((unsigned char)bit)) {
        case '0': return 1;
        case '1': return 2;
        case 'x': return 4;
        case 'z': return 8;
        default: return 15;
    }
}

// An earlier, deferred writer may still cause a callback during the next
// assignment. Only its actual targets and evaluated four-state bits compete.
static void remember_deferred_modport(const struct ModportWrite *write) {
    struct ModportTarget *target = &modport_targets[write->watch];
    if (target->deferred_tick != modport_tick) {
        target->deferred_tick = modport_tick;
        memset(target->deferred_values, 0, sizeof(target->deferred_values));
    }
    if (write->offset == SIZE_MAX) {
        memset(target->deferred_values, 15, sizeof(target->deferred_values));
        return;
    }
    for (size_t bit = 0; bit < write->width; ++bit)
        target->deferred_values[write->offset + bit] |= modport_value_mask(write->value[bit]);
}

static void observe_modport_change(const struct Watch *watch, const char *bits) {
    if (!modport_active || tick() != modport_tick) return;
    const int index = (int)(watch - watches);
    struct ModportTarget *target = &modport_targets[index];
    if (!target->tracked || target->uncertain || !strcasecmp(target->prior, bits)) return;
    if (target->deferred_tick == modport_tick) {
        for (int bit = 0; bit < watch->width; ++bit) {
            const unsigned char value = modport_value_mask(bits[bit]);
            if (modport_value_mask(target->prior[bit]) != value &&
                (target->deferred_values[bit] & value)) {
                target->uncertain = 1;
                return;
            }
        }
    }
    size_t match = modport_count;
    for (size_t item = 0; item < modport_count; ++item) {
        const struct ModportWrite *write = &modport_writes[item];
        if (write->watch != index) continue;
        const size_t end = write->offset + write->width;
        if (strncasecmp(target->prior, bits, write->offset) ||
            strncasecmp(write->value, bits + write->offset, write->width) ||
            strcasecmp(target->prior + end, bits + end))
            continue;
        if (match != modport_count || write->value_change) {
            target->uncertain = 1;
            return;
        }
        match = item;
    }
    if (match == modport_count) {
        target->uncertain = 1;
        return;
    }
    // on_change has just emitted the callback and advanced the ordinal.
    modport_writes[match].value_change = ordinal;
    modport_order[modport_observed++] = match;
    strcpy(target->prior, bits);
}

static void finish_modport_observation(void) {
    if (modport_active) {
        const int same_tick = tick() == modport_tick;
        for (size_t index = 0; index < watch_count; ++index) {
            struct ModportTarget *target = &modport_targets[index];
            if (!target->tracked || target->uncertain) continue;
            const char *bits = packed_value(&watches[index]);
            if (!same_tick || !bits || strcasecmp(bits, target->prior)) target->uncertain = 1;
        }
    }
    modport_active = 0;
    for (size_t index = 0; index < modport_observed; ++index) {
        struct ModportWrite *write = &modport_writes[modport_order[index]];
        if (!modport_targets[write->watch].uncertain) {
            emit_probe_with_steps(&probes[write->probe], "assignment-committed",
                                  write->value, write->evaluation, "simulator-commit",
                                  NULL, NULL, NULL, NULL, 0, NULL, write->value_change);
            pending_blocking[write->probe] = 0;
        }
    }
    for (size_t index = 0; index < modport_count; ++index) {
        const int watch = modport_writes[index].watch;
        if (watch >= 0) {
            modport_targets[watch].tracked = 0;
            modport_targets[watch].uncertain = 0;
        }
    }
    modport_count = 0;
    modport_observed = 0;
    modport_covered = 0;
}

static void finish_deferred_modport(int competing_write) {
    if (!modport_deferred) return;
    modport_deferred = 0;
    const size_t count = modport_count;
    finish_modport_observation();
    for (size_t item = 0; item < count; ++item) {
        const struct ModportWrite *write = &modport_writes[item];
        uint64_t *pending = &pending_blocking[write->probe];
        if (!*pending) continue;
        if (competing_write && write->watch >= 0) remember_deferred_modport(write);
        emit_probe(&probes[write->probe], "assignment-unobserved", NULL, *pending, NULL);
        *pending = 0;
    }
}

static PLI_INT32 on_modport_read_only(p_cb_data callback) {
    (void)callback;
    modport_read_only_pending = 0;
    if (!failed) finish_deferred_modport(0);
    return 0;
}

static void record_modport_write(const struct Probe *probe, const char *value, svBit committed) {
    const size_t index = (size_t)(probe - probes);
    uint64_t *pending = &pending_blocking[index];
    if (!committed) finish_deferred_modport(1);
    if (modport_count &&
        strcmp(probe_owners[index], probe_owners[modport_writes[0].probe])) {
        recording_failed("interleaved modport assignment probe for", probe->instance);
        return;
    }
    if (committed) {
        if (modport_deferred) return;
        if (modport_active && !modport_observed) {
            if (!modport_read_only_pending) {
                s_cb_data entry = {
                    .reason = cbReadOnlySynch, .cb_rtn = on_modport_read_only, .time = &zero_delay,
                };
                modport_read_only_pending = vpi_register_cb(&entry) != NULL;
            }
            if (modport_read_only_pending) {
                modport_deferred = 1;
                return;
            }
        }
        if (modport_count) finish_modport_observation();
        if (*pending) {
            emit_probe(probe, "assignment-unobserved", NULL, *pending, NULL);
            *pending = 0;
        }
        return;
    }
    const size_t width = strspn(value, "01xzXZ");
    if (*pending || modport_active || modport_count == MAX_MODPORT_COMPONENTS ||
        !width || width > MAX_PACKED_WIDTH || value[width]) {
        recording_failed("invalid modport evaluation for", probe->instance);
        return;
    }
    *pending = ordinal + 1;
    struct ModportWrite *write = &modport_writes[modport_count++];
    write->probe = index;
    write->evaluation = *pending;
    write->width = width;
    write->watch = -1;
    write->value_change = 0;
    memcpy(write->value, value, width + 1);
    emit_probe(probe, "assignment-evaluated", value, 0, NULL);
    modport_covered += width;
    // The last evaluation precedes the original assignment. A partial probe
    // map can omit a competing component, so it cannot confirm a transition.
    if (modport_covered != modport_widths[index]) return;
    for (size_t item = 0; item < modport_count; ++item)
        arm_modport_write(&modport_writes[item]);
    modport_tick = tick();
    modport_active = 1;
}
#endif

void wave_workbench_blocking_evaluate_sampled(const char *site, const char *value,
                                             const char *operands) {
    write_assignment(site, value, 0, operands, NULL, NULL);
}

void wave_workbench_blocking_evaluate_guarded(const char *site, const char *value,
                                             const char *operands, const char *guards) {
    write_assignment(site, value, 0, operands, NULL, guards);
}

void wave_workbench_begin_evaluation(const char *site) {
    const struct Probe *probe = find_probe(site);
    if (!probe) return;
    if (pending_read_count == sizeof(pending_reads) / sizeof(*pending_reads)) {
        recording_failed("file read evaluation stack overflow for", probe->instance);
        return;
    }
    pending_reads[pending_read_count++] = (struct FileRead){ .probe = probe };
}

void wave_workbench_file_read(const char *site, int offset, int value) {
    if (!ready || failed || !dpi_execution || !pending_read_count) return;
    const char *instance = svGetNameFromScope(svGetScope());
    struct FileRead *read = &pending_reads[pending_read_count - 1];
    if (!instance || strcmp(instance, read->probe->instance)) return;
    const size_t len = strlen(site);
    if (!len || len >= sizeof(read->site) ||
        site[strspn(site, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-")] ||
        *read->site || value < -1 || value > 255) {
        recording_failed("invalid file read for", read->probe->instance);
        return;
    }
    if (offset < 0) return; // The file position is unavailable for a non-seekable input.
    memcpy(read->site, site, len + 1);
    read->offset = offset;
    read->value = value;
}

void wave_workbench_process(const char *site) {
    const struct Probe *probe = find_probe(site);
    if (probe) emit_probe(probe, "process-trigger", NULL, 0, NULL);
}

void wave_workbench_branch(const char *site) {
    const struct Probe *probe = find_probe(site);
    if (probe) emit_probe(probe, "branch-taken", NULL, 0, NULL);
}

#ifdef WAVE_WORKBENCH_VCS_NBA_TAGS
enum { MAX_PENDING_NBA = 4096 };
#ifndef WAVE_WORKBENCH_NBA_INDEX_TAG_COUNT
#define WAVE_WORKBENCH_NBA_INDEX_TAG_COUNT 1
#endif

struct NbaEvaluation {
    const struct Probe *probe;
    struct NbaEvaluation *next;
    uint64_t token;
    int range[2];
    int effective_range[2];
    size_t offset;
    size_t width;
    size_t rhs_offset;
    char value[];
};

struct NbaQueue {
    struct NbaEvaluation *head;
    struct NbaEvaluation *tail;
};

struct NbaTarget {
    const struct Probe *probe;
    const struct Watch *watch;
    vpiHandle target;
    s_vpi_time time;
    s_vpi_value value;
    struct NbaQueue queues[WAVE_WORKBENCH_NBA_INDEX_TAG_COUNT];
    unsigned tag_count;
    uint64_t exhausted_at;
    int exhausted;
    size_t count;
    int layout_known;
    int64_t left;
    int64_t right;
    int width;
};

static struct NbaTarget nba_targets[sizeof(probes) / sizeof(*probes)];
static size_t nba_target_count;
static struct NbaTarget *nba_by_probe[sizeof(probes) / sizeof(*probes)];

static const int *captured_range(const struct NbaEvaluation *evaluation) {
    return probe_targets[evaluation->probe - probes].selected >= 2
        ? evaluation->range : NULL;
}

static void discard_nba(struct NbaTarget *target, struct NbaQueue *queue) {
    struct NbaEvaluation *head = queue->head;
    queue->head = head->next;
    if (!queue->head) queue->tail = NULL;
    --target->count;
    free(head);
}

static unsigned nba_tag_for_range(const struct NbaTarget *target,
                                  size_t offset, size_t width) {
    if (target->tag_count == 1) return 0;
    unsigned available = target->tag_count;
    for (unsigned lane = 0; lane < target->tag_count; ++lane) {
        const struct NbaEvaluation *pending = target->queues[lane].head;
        if (pending && pending->offset == offset && pending->width == width)
            return lane;
        if (!pending && available == target->tag_count) available = lane;
    }
    return available;
}

static uint64_t coalesced_nba_change(const struct NbaTarget *target,
                                     const struct NbaQueue *queue,
                                     const struct NbaEvaluation *observed,
                                     const char *target_bits) {
    const struct Watch *watch = target->watch;
    if (!watch || queue->head == observed ||
        (target->exhausted && target->exhausted_at == watch->last_change_tick) ||
        watch->last_change_tick != tick() || watch->last_change != ordinal ||
        watch->last_change <= observed->token || watch->prior_change > observed->token ||
        strcasecmp(watch->last_bits, target_bits))
        return 0;
    for (unsigned lane = 0; lane < target->tag_count; ++lane)
        if (&target->queues[lane] != queue && target->queues[lane].head)
            return 0;
    // The target changed once after the last evaluation, immediately before
    // its tag. A skipped evaluation that matches those bits makes the link ambiguous.
    for (const struct NbaEvaluation *prior = queue->head; prior != observed; prior = prior->next)
        if (strcmp(prior->probe->process, observed->probe->process) ||
            !strncasecmp(target_bits + prior->offset, prior->value + prior->rhs_offset, prior->width))
            return 0;
    return watch->last_change;
}

static uint64_t read_nba_tag(p_cb_data callback, const struct Probe *probe) {
    s_vpi_value value = { .format = vpiBinStrVal };
    vpi_get_value(callback->obj, &value);
    const char *bits = value.value.str;
    if (!bits || strlen(bits) != 64 || bits[strspn(bits, "01")]) {
        recording_failed("invalid NBA observation tag for", probe->signal);
        return 0;
    }
    const uint64_t encoded = (uint64_t)strtoull(bits, NULL, 2);
    if (!encoded) recording_failed("empty NBA observation tag for", probe->signal);
    return encoded;
}

#ifdef WAVE_WORKBENCH_NBA_SCHEDULE_TAGS
// A per-site tag and the shared commit tag may fire in either order.
// Sample the actual destination at this callback without consuming a pending
// evaluation or manufacturing a value change from the scheduled RHS.
static PLI_INT32 on_nba_schedule(p_cb_data callback) {
    if (failed || !ready) return 0;
    const struct Probe *probe = (const struct Probe *)callback->user_data;
    const size_t index = (size_t)(probe - probes);
    const struct ProbeTarget *selection = &probe_targets[index];
    const struct NbaTarget *target = nba_by_probe[index];
    const uint64_t token = read_nba_tag(callback, probe);
    if (!token) return 0;
    s_vpi_value value = { .format = vpiBinStrVal };
    vpi_get_value(target->target, &value);
    const size_t start = selection->selected
        ? (size_t)llabs((int64_t)selection->left - target->left) : 0;
    const size_t width = selection->selected
        ? (size_t)llabs((int64_t)selection->left - selection->right) + 1 : (size_t)target->width;
    if (token > ordinal || width > MAX_PACKED_WIDTH || !width || !value.value.str ||
        strlen(value.value.str) != (size_t)target->width || start + width > (size_t)target->width) {
        recording_failed("invalid NBA schedule readback for", probe->signal);
        return 0;
    }
    char sampled[MAX_PACKED_WIDTH + 1];
    memcpy(sampled, value.value.str + start, width);
    sampled[width] = '\0';
    emit_probe(probe, "nba-tag-observed", sampled, token, NULL);
    return 0;
}
#endif

static PLI_INT32 on_nba_tag(p_cb_data callback) {
    if (failed || !ready) return 0;
    struct NbaTarget *target = (struct NbaTarget *)callback->user_data;
    const uint64_t encoded = read_nba_tag(callback, target->probe);
    if (!encoded) return 0;
    const uint64_t token = encoded / target->tag_count;
    struct NbaQueue *queue = &target->queues[encoded % target->tag_count];
    struct NbaEvaluation *observed = queue->head;
    while (observed && observed->token != token) observed = observed->next;
    if (!observed) {
        recording_failed("NBA tag has no recorded evaluation for", target->probe->signal);
        return 0;
    }
    s_vpi_value value = { .format = vpiBinStrVal };
    vpi_get_value(target->target, &value);
    const char *target_bits = value.value.str;
    const size_t width = observed->width;
    const size_t offset = observed->offset;
    const char *written_bits = observed->value + observed->rhs_offset;
    const int matches = target_bits && strlen(target_bits) == (size_t)target->width &&
        offset + width <= (size_t)target->width &&
        !strncmp(target_bits + offset, written_bits, width);
    const uint64_t value_change = matches ? coalesced_nba_change(target, queue, observed, target_bits) : 0;
    while (queue->head != observed) {
        const struct NbaEvaluation *prior = queue->head;
        emit_probe_at(prior->probe, "assignment-unobserved", NULL, prior->token,
                      NULL, captured_range(prior), NULL, NULL);
        discard_nba(target, queue);
    }
    const int *attempt = captured_range(observed);
    if (matches && (observed->rhs_offset || value_change))
        emit_probe_with_steps(observed->probe, "assignment-committed", written_bits,
                              observed->token, "simulator-commit",
                              observed->rhs_offset ? observed->effective_range : attempt,
                              NULL, NULL, NULL, 0, observed->rhs_offset ? attempt : NULL,
                              value_change);
    else
        emit_probe_at(observed->probe, matches ? "assignment-committed" : "assignment-unobserved",
                      matches ? written_bits : NULL, observed->token,
                      matches ? "simulator-commit" : NULL, attempt, NULL, NULL);
    discard_nba(target, queue);
    return 0;
}

static uint64_t evaluate_nba(const char *site, const char *value, const char *index,
                             const char *operands, const char *guards) {
    const struct Probe *probe = find_probe(site);
    if (!probe) return 0;
    struct NbaTarget *target = nba_by_probe[probe - probes];
    const struct ProbeTarget *probe_target = &probe_targets[probe - probes];
    const int dynamic = probe_target->selected >= 2;
    const size_t width = strlen(value);
    const size_t expected = !target ? 0 : dynamic
        ? (size_t)llabs((int64_t)probe_target->left) + 1
        : probe_target->selected
          ? (size_t)llabs((int64_t)probe_target->left - probe_target->right) + 1
          : (size_t)target->width;
    if (!target || dynamic != (index != NULL) ||
        (operands && !write_operand_values(NULL, operands, NULL)) ||
        (guards && !write_guard_entries(NULL, guards)) ||
        !width || width > MAX_PACKED_WIDTH || value[strspn(value, "01xzXZ")] ||
        width != expected ||
        target->count == MAX_PENDING_NBA) {
        recording_failed("NBA evaluation or capture limit invalid for", probe->signal);
        return 0;
    }
    const uint64_t token = ordinal + 1;
    int range[2] = { probe_target->left, probe_target->right };
    int effective_range[2] = { range[0], range[1] };
    size_t effective_width = width;
    if (dynamic) {
        char *end;
        errno = 0;
        const long long selected = strtoll(index, &end, 10);
        const int64_t lower = target->left < target->right ? target->left : target->right;
        const int64_t upper = target->left > target->right ? target->left : target->right;
        if (errno || end == index || *end || selected < INT32_MIN || selected > INT32_MAX) {
            emit_probe_at(probe, "assignment-evaluated", value, 0, NULL, NULL, operands, guards);
            const int unknown_index = index[0] && !index[1] && strchr("xXzZ", index[0]);
            emit_probe(probe, unknown_index ? "assignment-no-target" : "assignment-unobserved",
                       NULL, token, NULL);
            return 0;
        }
        const int64_t other = selected + probe_target->left;
        const int64_t first = selected < other ? selected : other;
        const int64_t last = selected > other ? selected : other;
        const int outside = first > upper || last < lower;
        if (outside || first < INT32_MIN || last > INT32_MAX) {
            emit_probe_at(probe, "assignment-evaluated", value, 0, NULL, NULL, operands, guards);
            emit_probe(probe, outside ? "assignment-no-target" : "assignment-unobserved",
                       NULL, token, NULL);
            return 0;
        }
        const int ascending = target->left <= target->right;
        const int64_t effective_first = first < lower ? lower : first;
        const int64_t effective_last = last > upper ? upper : last;
        range[0] = (int)(ascending ? first : last);
        range[1] = (int)(ascending ? last : first);
        effective_range[0] = (int)(ascending ? effective_first : effective_last);
        effective_range[1] = (int)(ascending ? effective_last : effective_first);
        effective_width = (size_t)(effective_last - effective_first + 1);
    }
    const size_t offset = probe_target->selected
        ? (size_t)llabs((int64_t)effective_range[0] - target->left) : 0;
    const int *attempted = dynamic ? range : NULL;
    const unsigned lane = nba_tag_for_range(target, offset, effective_width);
    if (lane == target->tag_count) {
        target->exhausted = 1;
        target->exhausted_at = tick();
        emit_probe_at(probe, "assignment-evaluated", value, 0, NULL, attempted, operands, guards);
        emit_probe_at(probe, "assignment-unobserved", NULL, token, NULL, attempted, NULL, NULL);
        // A zero token selects the original NBA without a tag in the generated RTL.
        return 0;
    }
    struct NbaEvaluation *pending = malloc(sizeof(*pending) + width + 1);
    if (!pending) {
        recording_failed("cannot retain NBA evaluation for", probe->signal);
        return 0;
    }
    pending->probe = probe;
    pending->next = NULL;
    pending->token = token;
    memcpy(pending->range, range, sizeof(range));
    memcpy(pending->effective_range, effective_range, sizeof(effective_range));
    pending->offset = offset;
    pending->width = effective_width;
    // VCS truncates the evaluated RHS to the low bits of the in-range selection.
    pending->rhs_offset = width - effective_width;
    memcpy(pending->value, value, width + 1);
    // Reuse a tag for successive writes to the same effective destination.
    struct NbaQueue *queue = &target->queues[lane];
    if (queue->tail) queue->tail->next = pending;
    else queue->head = pending;
    queue->tail = pending;
    ++target->count;
    emit_probe_at(probe, "assignment-evaluated", value, 0, NULL,
                  captured_range(pending), operands, guards);
    return token * target->tag_count + lane;
}

unsigned long long wave_workbench_nba_evaluate(const char *site, const char *value) {
    return evaluate_nba(site, value, NULL, NULL, NULL);
}

unsigned long long wave_workbench_nba_evaluate_index(const char *site, const char *value,
                                                     const char *index) {
    return evaluate_nba(site, value, index, NULL, NULL);
}

unsigned long long wave_workbench_nba_evaluate_index_sampled(
    const char *site, const char *value, const char *index,
    const char *operands, const char *guards) {
    return evaluate_nba(site, value, index, operands, *guards ? guards : NULL);
}

unsigned long long wave_workbench_nba_evaluate_sampled(const char *site, const char *value,
                                                       const char *operands) {
    return evaluate_nba(site, value, NULL, operands, NULL);
}

unsigned long long wave_workbench_nba_evaluate_guarded(const char *site, const char *value,
                                                       const char *operands, const char *guards) {
    return evaluate_nba(site, value, NULL, operands, guards);
}

unsigned long long wave_workbench_guard_tick(void) {
    return tick();
}

unsigned long long wave_workbench_guard_next_ordinal(void) {
    return ordinal;
}

#ifndef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
static int index_value(vpiHandle object) {
    s_vpi_value value = { .format = vpiIntVal };
    vpi_get_value(object, &value);
    return value.value.integer;
}
#endif

static int packed_layout(struct NbaTarget *target) {
    if (target->layout_known) return 1;
    vpiHandle left = vpi_handle(vpiLeftRange, target->target);
    vpiHandle right = vpi_handle(vpiRightRange, target->target);
    if (!left || !right) return 0;
    target->left = index_value(left);
    target->right = index_value(right);
    target->layout_known = llabs(target->left - target->right) + 1 == target->width;
    return target->layout_known;
}

static int register_nba_targets(void) {
    for (size_t index = 0; index < sizeof(probes) / sizeof(*probes); ++index) {
        const struct Probe *probe = &probes[index];
        const struct ProbeTarget *selection = &probe_targets[index];
        if (strcmp(probe->kind, "nonblocking")) continue;
        struct NbaTarget *target = NULL;
        for (size_t i = 0; i < nba_target_count; ++i) {
            const struct ProbeTarget *other = &probe_targets[nba_targets[i].probe - probes];
            if (!strcmp(nba_targets[i].probe->instance, probe->instance) &&
                !strcmp(nba_targets[i].probe->signal, probe->signal) &&
                other->indexed_tags == selection->indexed_tags &&
                ((other->tag && selection->tag && !strcmp(other->tag, selection->tag)) ||
                  (!other->tag && !selection->tag))) {
                target = &nba_targets[i];
                break;
            }
        }
        if (!target) {
            target = &nba_targets[nba_target_count++];
            target->probe = probe;
            target->tag_count = selection->indexed_tags ? WAVE_WORKBENCH_NBA_INDEX_TAG_COUNT : 1;
            char name[8192];
            int length = snprintf(name, sizeof(name), "%s.%s", probe->instance, probe->signal);
            if (length > 0 && (size_t)length < sizeof(name)) {
                target->target = vpi_handle_by_name(name, NULL);
                for (size_t watch = 0; watch < watch_count; ++watch)
                    if (!strcmp(name, watches[watch].path)) {
                        target->watch = &watches[watch];
                        break;
                    }
            }
            length = snprintf(name, sizeof(name), "%s.wave_workbench_nba_tag_%s",
                              probe->instance, probe->signal);
            if (selection->tag)
                length = snprintf(name, sizeof(name), "%s.%s", probe->instance, selection->tag);
            if (!target->target || length <= 0 || (size_t)length >= sizeof(name)) {
                recording_failed("NBA probe target or tag unavailable for", probe->instance);
                return 0;
            }
            target->width = vpi_get(vpiSize, target->target);
            target->time.type = vpiSimTime;
            target->value.format = vpiBinStrVal;
            for (unsigned lane = 0; lane < target->tag_count; ++lane) {
                if (selection->indexed_tags) {
                    const int suffix = snprintf(name + length, sizeof(name) - (size_t)length, "[%u]", lane);
                    if (suffix <= 0 || (size_t)suffix >= sizeof(name) - (size_t)length) {
                        recording_failed("NBA probe tag path too long for", probe->instance);
                        return 0;
                    }
                }
                vpiHandle tag = vpi_handle_by_name(name, NULL);
                if (!tag || vpi_get(vpiSize, tag) != 64) {
                    recording_failed("NBA probe tag unavailable for", probe->instance);
                    return 0;
                }
                s_cb_data cb = {
                    .reason = cbValueChange, .cb_rtn = on_nba_tag, .obj = tag,
                    .time = &target->time, .value = &target->value, .user_data = (PLI_BYTE8 *)target,
                };
                if (!vpi_register_cb(&cb)) {
                    recording_failed("NBA tag callback unavailable for", probe->instance);
                    return 0;
                }
            }
        }
        if (selection->selected == 3) {
            if (target->width != selection->right ||
                (target->layout_known &&
                 (target->left != target->width - 1 || target->right != 0))) {
                recording_failed("NBA packed coordinate width differs from RTL for", probe->signal);
                return 0;
            }
            target->left = target->width - 1;
            target->right = 0;
            target->layout_known = 1;
        }
        if (selection->selected && !packed_layout(target)) {
            recording_failed("NBA packed range unavailable for", probe->signal);
            return 0;
        }
        if (selection->selected) {
            probe_layouts[index][0] = (int)target->left;
            probe_layouts[index][1] = (int)target->right;
        }
        if (selection->selected == 1) {
            const int step = target->left <= target->right ? 1 : -1;
            const int64_t first = ((int64_t)selection->left - target->left) * step;
            const int64_t last = ((int64_t)selection->right - target->left) * step;
            if (first < 0 || last < first || last >= target->width) {
                recording_failed("NBA probe range differs from the RTL layout for", probe->signal);
                return 0;
            }
        }
        nba_by_probe[index] = target;
#ifdef WAVE_WORKBENCH_NBA_SCHEDULE_TAGS
        static const char *const schedule_tags[] = WAVE_WORKBENCH_NBA_SCHEDULE_TAGS;
        if (schedule_tags[index]) {
            char name[8192];
            const int length = snprintf(name, sizeof(name), "%s.%s", probe->instance, schedule_tags[index]);
            vpiHandle tag = length > 0 && (size_t)length < sizeof(name) ? vpi_handle_by_name(name, NULL) : NULL;
            s_cb_data cb = {
                .reason = cbValueChange, .cb_rtn = on_nba_schedule, .obj = tag,
                .time = &target->time, .value = &target->value, .user_data = (PLI_BYTE8 *)probe,
            };
            if (selection->selected > 1 || target->tag_count != 1 ||
                !tag || vpi_get(vpiSize, tag) != 64 || !vpi_register_cb(&cb)) {
                recording_failed("NBA schedule tag unavailable for", probe->instance);
                return 0;
            }
        }
#endif
    }
    nba_execution = nba_target_count != 0;
    return 1;
}
#endif
#endif

static const char *packed_value(const struct Watch *watch) {
    s_vpi_value value = { .format = vpiBinStrVal };
    vpi_get_value(watch->object, &value);
    const char *bits = value.value.str;
    if (!bits || strlen(bits) != (size_t)watch->width ||
        bits[strspn(bits, "01xzXZ")] != '\0') {
        recording_failed("unavailable packed value for", watch->path);
        return NULL;
    }
    return bits;
}

static void write_json_string(FILE *stream, const char *value);

enum { MAX_PENDING_EXTERNAL_WRITES = 64 };
struct PendingExternalWrite {
    const struct Watch *watch;
    char value[MAX_PACKED_WIDTH + 1];
    uint64_t dueTick;
    int hasDueTick;
    int active;
    s_vpi_time delay;
    vpiHandle timer;
};
static struct PendingExternalWrite pending_external_writes[MAX_PENDING_EXTERNAL_WRITES];
static size_t pending_external_write_count;

static const struct Watch *external_watch(vpiHandle object) {
    if (!object) return NULL;
    const char *objectPath = vpi_get_str(vpiFullName, object);
    for (size_t index = 0; index < watch_count; ++index)
        if (vpi_compare_objects(watches[index].object, object) ||
            (objectPath && !strcmp(watches[index].path, objectPath)))
            return &watches[index];
    return NULL;
}

static void write_external_event(const struct Watch *watch, const char *value) {
    if (!recording || failed || !ready || !watch || !value) return;
    const char *dot = strrchr(watch->path, '.');
    if (!dot || dot == watch->path || !dot[1]) return;
    char instance[4097];
    const size_t instanceLength = (size_t)(dot - watch->path);
    if (instanceLength >= sizeof(instance)) return;
    memcpy(instance, watch->path, instanceLength);
    instance[instanceLength] = '\0';
    const uint64_t capturedTick = tick();
    fprintf(recording,
            "{\"tick\":\"%" PRIu64 "\",\"ordinal\":%" PRIu64
            ",\"kind\":\"external-observation\",\"instance\":",
            capturedTick, ordinal);
    write_json_string(recording, instance);
    fputs(",\"signal\":", recording);
    write_json_string(recording, watch->signal);
    fprintf(recording,
            ",\"externalWrite\":{\"api\":\"vpi_put_value\",\"value\":\"%s\",\"captured\":{\"tick\":\"%" PRIu64 "\",\"ordinal\":%" PRIu64 "}}}\n",
            value, capturedTick, ordinal);
    ++ordinal;
}

static PLI_INT32 on_external_delay(p_cb_data callback) {
    struct PendingExternalWrite *pending =
        (struct PendingExternalWrite *)callback->user_data;
    if (!pending || !pending->active) return 0;
    pending->active = 0;
    pending->timer = NULL;
    write_external_event(pending->watch, pending->value);
    return 0;
}

void wave_workbench_vpi_external_write(vpiHandle object) {
    if (!recording || failed || !ready || !object) return;
    const struct Watch *watch = external_watch(object);
    if (!watch) return;
    const char *value = packed_value(watch);
    if (!value) return;
    write_external_event(watch, value);
}

static void complete_pending_external_write(const struct Watch *watch, const char *value) {
    const uint64_t currentTick = tick();
    for (size_t index = 0; index < pending_external_write_count;) {
        struct PendingExternalWrite *pending = &pending_external_writes[index];
        if (!pending->active) {
            ++index;
            continue;
        }
        if (pending->hasDueTick && pending->dueTick < currentTick) {
            pending->active = 0;
            continue;
        }
        if (pending->watch != watch || strcmp(pending->value, value) ||
            (pending->hasDueTick && pending->dueTick != currentTick)) {
            ++index;
            continue;
        }
        write_external_event(watch, value);
        if (!pending->hasDueTick) {
            pending->active = 0;
            return;
        }
        for (size_t cursor = 0; cursor < pending_external_write_count;) {
            struct PendingExternalWrite *entry = &pending_external_writes[cursor];
            if (entry->active && entry->watch == watch && entry->hasDueTick &&
                entry->dueTick == currentTick && !strcmp(entry->value, value)) {
                entry->active = 0;
                continue;
            }
            ++cursor;
        }
        return;
    }
}

static int external_value_bits(const p_vpi_value value, int width,
                               char *bits, size_t capacity) {
    if (!value || !bits || width <= 0 || (size_t)width + 1 > capacity) return 0;
    if (value->format == vpiBinStrVal && value->value.str &&
        strlen(value->value.str) == (size_t)width &&
        value->value.str[strspn(value->value.str, "01xzXZ")] == '\0') {
        memcpy(bits, value->value.str, (size_t)width + 1);
        return 1;
    }
    if (value->format == vpiVectorVal && value->value.vector) {
        const size_t words = ((size_t)width + 31) / 32;
        for (int offset = 0; offset < width; ++offset) {
            const int bit = width - offset - 1;
            const size_t word = (size_t)bit / 32;
            const uint32_t mask = 1U << (bit % 32);
            if (word >= words) return 0;
            const uint32_t aval = value->value.vector[word].aval;
            const uint32_t bval = value->value.vector[word].bval;
            bits[offset] = !(bval & mask) ? ((aval & mask) ? '1' : '0')
              : ((aval & mask) ? 'x' : 'z');
        }
        bits[width] = '\0';
        return 1;
    }
    if (value->format == vpiHexStrVal && value->value.str) {
        const size_t digits = strlen(value->value.str);
        const size_t fullWidth = digits * 4;
        if (!digits || fullWidth < (size_t)width || fullWidth > MAX_PACKED_WIDTH)
            return 0;
        char expanded[MAX_PACKED_WIDTH + 1];
        size_t cursor = 0;
        for (size_t digit = 0; digit < digits; ++digit) {
            const unsigned char character = (unsigned char)value->value.str[digit];
            const char *unknown = character == 'x' || character == 'X' ? "xxxx" :
                character == 'z' || character == 'Z' ? "zzzz" : NULL;
            if (unknown) {
                memcpy(expanded + cursor, unknown, 4);
                cursor += 4;
                continue;
            }
            const char *hex = strchr("0123456789abcdefABCDEF", character);
            if (!hex) return 0;
            const unsigned value = (unsigned)(hex - "0123456789abcdefABCDEF") & 0xfU;
            for (int bit = 3; bit >= 0; --bit)
                expanded[cursor++] = (value & (1U << bit)) ? '1' : '0';
        }
        memcpy(bits, expanded + fullWidth - (size_t)width, (size_t)width);
        bits[width] = '\0';
        return 1;
    }
    if (value->format != vpiIntVal || width > 32) return 0;
    const uint32_t integer = (uint32_t)value->value.integer;
    for (int offset = 0; offset < width; ++offset)
        bits[offset] = ((integer >> (width - offset - 1)) & 1U) ? '1' : '0';
    bits[width] = '\0';
    return 1;
}

void wave_workbench_vpi_external_schedule(vpiHandle object, p_vpi_value value,
                                          p_vpi_time delay, PLI_INT32 flags) {
    if (!recording || failed || !ready || !object) return;
    if ((flags & ~vpiReturnEvent) == vpiNoDelay) {
        wave_workbench_vpi_external_write(object);
        return;
    }
    const struct Watch *watch = external_watch(object);
    if (!watch) return;
    size_t slot = 0;
    for (; slot < pending_external_write_count && pending_external_writes[slot].active; ++slot);
    if (slot == pending_external_write_count &&
        pending_external_write_count == MAX_PENDING_EXTERNAL_WRITES)
        return;
    if (slot == pending_external_write_count) ++pending_external_write_count;
    struct PendingExternalWrite *pending = &pending_external_writes[slot];
    memset(pending, 0, sizeof(*pending));
    pending->watch = watch;
    pending->hasDueTick = delay && delay->type == vpiSimTime;
    pending->dueTick = pending->hasDueTick
      ? tick() + ((uint64_t)delay->high << 32 | (uint32_t)delay->low)
      : 0;
    if (!external_value_bits(value, watch->width, pending->value,
                             sizeof(pending->value))) {
        return;
    }
    pending->active = 1;
    if (pending->hasDueTick && delay) {
        pending->delay = *delay;
        s_cb_data callback = {
            .reason = cbAfterDelay,
            .cb_rtn = on_external_delay,
            .time = &pending->delay,
            .user_data = (PLI_BYTE8 *)pending,
        };
        pending->timer = vpi_register_cb(&callback);
    }
}

static char sampled_values[MAX_WATCHES][MAX_PACKED_WIDTH + 1];

static int read_sampled_values(void) {
    for (size_t index = 0; index < watch_count; ++index) {
        const char *bits = packed_value(&watches[index]);
        if (!bits) return 0;
        memcpy(sampled_values[index], bits, (size_t)watches[index].width + 1);
    }
    return 1;
}

static void write_sampled_values(FILE *stream) {
    fputc('{', stream);
    for (size_t index = 0; index < watch_count; ++index)
        fprintf(stream, "%s\"%s\":\"%s\"", index ? "," : "",
                watches[index].path, sampled_values[index]);
    fputc('}', stream);
}

static void write_json_string(FILE *stream, const char *value);

enum { MAX_RECORDED_DRIVERS = 32, MAX_RECORDED_DRIVER_BITS = 16, MAX_SLOT_DRIVER_SAMPLES = 16 };
enum DriverKind { DRIVER_ASSIGN, DRIVER_PRIMITIVE, DRIVER_PORT };

struct ContinuousDriverSample {
    char file[4097];
    char port[4097];
    char net[4097];
    int line;
    char bit;
    int strength;
    int source_strength;
    size_t net_index;
    enum DriverKind kind;
};

static int sample_has_drive(const struct ContinuousDriverSample *sample) {
    return sample->bit != 'z' && sample->strength > vpiHiZ;
}

static int read_driver_sample(vpiHandle driver, enum DriverKind kind, struct ContinuousDriverSample *result) {
    s_vpi_value value = { .format = vpiStrengthVal };
    vpi_get_value(driver, &value);
    if (value.format != vpiStrengthVal || !value.value.strength) return 0;
    const s_vpi_strengthval sample = *value.value.strength;
    if (sample.logic != vpi0 && sample.logic != vpi1 && sample.logic != vpiZ) return 0;
    const int strength = sample.logic == vpiZ ? vpiHiZ :
        sample.logic == vpi0 ? sample.s0 : sample.s1;
    if (strength != vpiHiZ && strength != vpiWeakDrive && strength != vpiPullDrive &&
        strength != vpiStrongDrive && strength != vpiSupplyDrive) return 0;
    result->bit = sample.logic == vpiZ ? 'z' : sample.logic == vpi0 ? '0' : '1';
    result->strength = strength;
    result->source_strength = strength;
    result->kind = kind;
    result->line = vpi_get(vpiLineNo, driver);
    const char *file = vpi_get_str(vpiFile, driver);
    if (!file || !*file || strlen(file) >= sizeof(result->file) || result->line < 1) return 0;
    strcpy(result->file, file);
    result->port[0] = '\0';
    if (kind != DRIVER_ASSIGN) {
        vpiHandle source = vpi_handle(kind == DRIVER_PORT ? vpiLowConn : vpiPrimitive, driver);
        const char *name = source ? vpi_get_str(vpiFullName, source) : NULL;
        const int valid = name && *name && strlen(name) < sizeof(result->port);
        if (valid) strcpy(result->port, name);
        if (source) vpi_free_object(source);
        if (kind == DRIVER_PORT && !valid) return 0;
    }
    return 1;
}

static int collect_output_ports(vpiHandle net, vpiHandle *observed, size_t observed_count,
                                vpiHandle *drivers, size_t capacity, size_t *count) {
    vpiHandle owner = vpi_handle(vpiModule, net);
    if (!owner) return 0;
    vpiHandle modules = vpi_iterate(vpiModule, owner);
    vpi_free_object(owner);
    if (!modules) return 0;
    // VCS can expose only one output port in vpiDriver even when several
    // child instances connect outputs to this net.
    for (vpiHandle module; (module = vpi_scan(modules));) {
        vpiHandle ports = vpi_iterate(vpiPort, module);
        for (vpiHandle port; ports && (port = vpi_scan(ports));) {
            const int direction = vpi_get(vpiDirection, port);
            if (direction != vpiOutput && direction != vpiInout) continue;
            vpiHandle connection = vpi_handle(vpiHighConn, port);
            if (!connection) continue;
            const int connected = vpi_compare_objects(connection, net);
            vpi_free_object(connection);
            if (!connected) continue;
            if (direction != vpiOutput || vpi_get(vpiSize, port) != 1 || *count >= capacity) {
                vpi_free_object(ports);
                vpi_free_object(modules);
                return 0;
            }
            for (size_t index = 0; index < observed_count; ++index)
                if (observed[index] && vpi_compare_objects(observed[index], port)) observed[index] = NULL;
            drivers[(*count)++] = port;
        }
    }
    for (size_t index = 0; index < observed_count; ++index)
        if (observed[index]) return 0;
    return 1;
}

enum { MAX_RECORDED_NETS = 16, MAX_RECORDED_ROUTE_TEXT = 512, MAX_SWITCH_SEARCH_NODES = 512 };

struct UncertainSwitch {
    char name[MAX_RECORDED_ROUTE_TEXT + 1];
    char control[MAX_RECORDED_ROUTE_TEXT + 1];
    char value;
    char requires;
    const char *kind;
    char file[MAX_RECORDED_ROUTE_TEXT + 1];
    int line;
    size_t from;
    size_t to;
};

struct SwitchBoundary {
    char name[4097];
    int invert;
    const struct WatchedDelayedSwitch *settled_switches;
    struct WatchedDelayedSwitch *candidates[MAX_RECORDED_NETS - 1];
    size_t candidate_count;
    unsigned int conducting_mask;
    int at_slot_end;
    int allow_indeterminate;
    int open_indeterminate;
    struct UncertainSwitch uncertain[MAX_RECORDED_NETS - 1];
    size_t uncertain_count;
};

static int is_resolved_wire(vpiHandle net, int type) {
    if (type != vpiNet && type != vpiNetBit) return 0;
    vpiHandle owner = type == vpiNetBit ? vpi_handle(vpiParent, net) : net;
    if (!owner) return 0;
    const int net_type = vpi_get(vpiNetType, owner);
    if (type == vpiNetBit) vpi_free_object(owner);
    return net_type == vpiWire || net_type == vpiTri;
}

static int readable_switch_delay(vpiHandle expression, unsigned depth, int *dynamic) {
    const int type = vpi_get(vpiType, expression);
    if (type == vpiConstant || type == vpiParameter) return 1;
    if (type == vpiRealVar || type == vpiTimeVar || type == vpiIntegerVar ||
        type == vpiIntVar || type == vpiShortIntVar || type == vpiLongIntVar || type == vpiByteVar ||
        type == vpiReg || type == vpiRegBit || type == vpiNet || type == vpiNetBit || type == vpiBitVar) {
        *dynamic = 1;
        return 1;
    }
    if (type != vpiOperation || !depth) return 0;
    const int operation = vpi_get(vpiOpType, expression);
    // Reading a delay must not execute a function or mutate simulator state.
    if ((operation < vpiMinusOp || operation > vpiMultiConcatOp) &&
        (operation < vpiArithLShiftOp || operation > vpiPowerOp)) return 0;
    vpiHandle operands = vpi_iterate(vpiOperand, expression);
    if (!operands) return 0;
    for (vpiHandle operand; (operand = vpi_scan(operands));) {
        const int readable = readable_switch_delay(operand, depth - 1, dynamic);
        vpi_free_object(operand);
        if (!readable) {
            vpi_free_object(operands);
            return 0;
        }
    }
    return 1;
}

static int switch_delay_integer(vpiHandle expression, uint64_t *duration) {
    s_vpi_error_info error;
    s_vpi_value value = { .format = vpiBinStrVal };
    vpi_get_value(expression, &value);
    if (vpi_chk_error(&error) || value.format != vpiBinStrVal || !value.value.str ||
        !*value.value.str || value.value.str[strspn(value.value.str, "01")]) return 0;
    // Decimal format retains the simulator's signedness for integral operations.
    value = (s_vpi_value) { .format = vpiDecStrVal };
    vpi_get_value(expression, &value);
    if (vpi_chk_error(&error) || value.format != vpiDecStrVal || !value.value.str) return 0;
    const char *digits = value.value.str + strspn(value.value.str, " ");
    if (*digits < '0' || *digits > '9') return 0;
    char *end;
    errno = 0;
    const uintmax_t magnitude = strtoumax(digits, &end, 10);
    if (errno || *end || magnitude > UINT64_MAX) return 0;
    *duration = (uint64_t)magnitude;
    return 1;
}

static int read_switch_delay(vpiHandle expression, uint64_t module_ticks_per_unit, uint64_t *ticks) {
    s_vpi_value value = { .format = vpiObjTypeVal };
    s_vpi_error_info error;
    vpi_get_value(expression, &value);
    if (vpi_chk_error(&error)) return 0;
    uint64_t duration;
    switch (value.format) {
    case vpiRealVal: {
        const double delay = value.value.real;
        if (!(delay >= 0 && delay < 0x1p64)) return 0;
        duration = (uint64_t)delay;
        if (delay == (double)duration) break;
        // Round fractional durations in the declaring scope before converting to global ticks.
        const double scaled = delay * (double)module_ticks_per_unit;
        if (!(scaled < 0x1p64)) return 0;
        duration = (uint64_t)scaled;
        if (scaled - (double)duration >= 0.5) ++duration;
        *ticks = duration;
        return 1;
    }
    case vpiScalarVal:
    case vpiIntVal:
    case vpiShortIntVal:
    case vpiLongIntVal:
    case vpiVectorVal:
    case vpiTimeVal:
        if (!switch_delay_integer(expression, &duration)) return 0;
        break;
    default:
        return 0;
    }
    if (duration > UINT64_MAX / module_ticks_per_unit) return 0;
    *ticks = duration * module_ticks_per_unit;
    return 1;
}

static void release_switch_delays(struct SwitchDelays *delays) {
    for (size_t index = 0; index < 2; ++index)
        if (delays->operand[index].expression) vpi_free_object(delays->operand[index].expression);
}

static int init_switch_operand(struct SwitchDelays *delays, int index, vpiHandle expression) {
    struct SwitchDelayOperand *operand = &delays->operand[index];
    operand->delays = delays;
    operand->expression = expression;
    return readable_switch_delay(expression, MAX_STATEMENT_DEPTH, &operand->dynamic);
}

static int switch_delay_expressions(vpiHandle delay, struct SwitchDelays *delays) {
    if (vpi_get(vpiType, delay) != vpiOperation || vpi_get(vpiOpType, delay) != vpiListOp)
        return init_switch_operand(delays, 1, delay);
    vpiHandle operands = vpi_iterate(vpiOperand, delay);
    vpi_free_object(delay);
    if (!operands) return 0;
    // The specification lists turn-on before turn-off.
    for (int index = 1; index >= 0; --index) {
        vpiHandle operand = vpi_scan(operands);
        if (!operand) return 0;
        if (!init_switch_operand(delays, index, operand)) {
            vpi_free_object(operands);
            return 0;
        }
    }
    vpiHandle extra = vpi_scan(operands);
    if (!extra) return 1;
    vpi_free_object(extra);
    vpi_free_object(operands);
    return 0;
}

static int init_switch_delays(vpiHandle primitive, struct SwitchDelays *delays) {
    vpiHandle module = vpi_handle(vpiModule, primitive);
    if (!module) return 0;
    const int unit = vpi_get(vpiTimeUnit, module);
    const int precision = vpi_get(vpiTimePrecision, module);
    vpi_free_object(module);
    if (unit > 0 || time_precision < -15 || precision < time_precision || precision > unit) return 0;
    delays->precision = precision;
    delays->module_ticks_per_unit = 1;
    for (int exponent = precision; exponent < unit; ++exponent) delays->module_ticks_per_unit *= 10;
    vpiHandle delay = vpi_handle(vpiDelay, primitive);
    return delay && switch_delay_expressions(delay, delays);
}

static int read_switch_operand(const struct SwitchDelayOperand *operand, uint64_t *ticks) {
    const struct SwitchDelays *delays = operand->delays;
    uint64_t duration;
    if (!read_switch_delay(operand->expression, delays->module_ticks_per_unit, &duration)) return 0;
    for (int exponent = time_precision; exponent < delays->precision; ++exponent) {
        if (duration > UINT64_MAX / 10) return 0;
        duration *= 10;
    }
    *ticks = duration;
    return 1;
}

static int switch_delay_ticks(const struct SwitchDelays *delays, int conducting, uint64_t *ticks) {
    const struct SwitchDelayOperand *operand = &delays->operand[conducting];
    if (!operand->expression) operand = &delays->operand[1];
    if (!operand->dynamic) return read_switch_operand(operand, ticks);
    if (!operand->valid) return 0;
    *ticks = operand->ticks;
    return 1;
}

static int switch_boundary_at(const char *name, struct SwitchBoundary *boundary, int *conducting) {
    if (!name || !*name || strlen(name) >= sizeof(boundary->name)) return 0;
    if (*boundary->name && strcmp(boundary->name, name)) return 0;
    strcpy(boundary->name, name);
    if (boundary->invert) *conducting = !*conducting;
    return 1;
}

static int delayed_switch_state(vpiHandle primitive, vpiHandle control, int enable,
                                int *conducting, struct SwitchBoundary *boundary, uint64_t time) {
    if (!control) return 0;
    struct SwitchDelays delays = { 0 };
    uint64_t duration;
    const int valid = init_switch_delays(primitive, &delays) &&
        !delays.operand[0].dynamic && !delays.operand[1].dynamic &&
        switch_delay_ticks(&delays, *conducting, &duration);
    release_switch_delays(&delays);
    if (!valid) return 0;
    if (!duration) return 1;
    const char bit = enable == vpi1 ? '1' : '0';
    for (size_t index = 0; index < watch_count; ++index) {
        const struct Watch *watch = &watches[index];
        if (watch->width != 1 || watch->driver_value != bit ||
            !vpi_compare_objects(watch->object, control)) continue;
        const uint64_t elapsed = time - watch->driver_value_tick;
        if (elapsed < duration) return 0;
        if (elapsed == duration)
            return switch_boundary_at(vpi_get_str(vpiFullName, primitive), boundary, conducting);
        return 1;
    }
    return 0;
}

static int sampled_switch_state(vpiHandle primitive, struct SwitchBoundary *boundary,
                                uint64_t time, int *conducting) {
    const char *name = vpi_get_str(vpiFullName, primitive);
    for (const struct WatchedDelayedSwitch *entry = boundary->settled_switches; name && entry; entry = entry->next) {
        if (strcmp(entry->name, name)) continue;
        for (size_t index = 0; index < boundary->candidate_count; ++index) {
            if (entry == boundary->candidates[index]) {
                *conducting = (boundary->conducting_mask >> index) & 1u;
                return 1;
            }
        }
        if (entry->deadline_collision && (boundary->at_slot_end || entry->effective_tick != time)) return 0;
        if (entry->conduction == SWITCH_INDETERMINATE ||
            (entry->requested == SWITCH_INDETERMINATE && entry->conduction == SWITCH_UNOBSERVED))
            return -1;
        if (entry->conduction == SWITCH_UNOBSERVED) return 0;
        if (!boundary->at_slot_end && (entry->effective_tick == time || (entry->timer && entry->due == time))) {
            const int pending = entry->timer && entry->due == time;
            const int previous = pending ? entry->conduction : entry->prior_conduction;
            int next = pending ? entry->requested : entry->conduction;
            if (previous == SWITCH_INDETERMINATE || next == SWITCH_INDETERMINATE) return -1;
            if (previous < 0 || previous == next || !switch_boundary_at(entry->name, boundary, &next))
                return 0;
            *conducting = next;
            return 1;
        }
        *conducting = entry->conduction;
        return 1;
    }
    return 0;
}

static int try_indeterminate_switch(vpiHandle primitive, vpiHandle control, int enable,
                                    struct SwitchBoundary *boundary, int *conducting, char requires) {
    if (!boundary->allow_indeterminate || !control || (enable != vpiX && enable != vpiZ)) return 0;
    const char *name = vpi_get_str(vpiFullName, primitive);
    if (!name || !*name || strlen(name) > MAX_RECORDED_ROUTE_TEXT) return 0;
    *conducting = !boundary->open_indeterminate;
    for (size_t index = 0; index < boundary->uncertain_count; ++index)
        if (!strcmp(boundary->uncertain[index].name, name)) return 1;
    if (boundary->open_indeterminate || boundary->uncertain_count == MAX_RECORDED_NETS - 1)
        return 0;
    struct UncertainSwitch next = { 0 };
    strcpy(next.name, name);
    const char *signal = vpi_get_str(vpiFullName, control);
    if (!signal || !*signal || strlen(signal) > MAX_RECORDED_ROUTE_TEXT) return 0;
    strcpy(next.control, signal);
    next.value = enable == vpiX ? 'x' : 'z';
    next.requires = requires;
    boundary->uncertain[boundary->uncertain_count++] = next;
    return 1;
}

// Follow a switch only when its conduction can be checked at this callback.
static int switch_peer(vpiHandle terminal, vpiHandle net, vpiHandle *peer, vpiHandle *switch_handle, int *resistive,
                       struct SwitchBoundary *boundary, uint64_t time, vpiHandle *switch_control) {
    vpiHandle primitive = vpi_handle(vpiPrimitive, terminal);
    if (!primitive) return 0;
    const int type = vpi_get(vpiType, primitive) == vpiSwitch ? vpi_get(vpiPrimType, primitive) : 0;
    const int here = vpi_get(vpiTermIndex, terminal);
    vpiHandle delay = type ? vpi_handle(vpiDelay, primitive) : NULL;
    *resistive = type == vpiRtranPrim || type == vpiRtranif0Prim || type == vpiRtranif1Prim;
    const int unconditional = type == vpiTranPrim || type == vpiRtranPrim;
    const int active_high = type == vpiTranif1Prim || type == vpiRtranif1Prim;
    const int active_low = type == vpiTranif0Prim || type == vpiRtranif0Prim;
    const int valid = (!delay || !unconditional) && (here == 0 || here == 1) &&
        (unconditional || active_high || active_low);
    vpiHandle terms = valid ? vpi_iterate(vpiPrimTerm, primitive) : NULL;
    int matched = 0;
    int enable = vpiX;
    vpiHandle remote = NULL;
    vpiHandle control = NULL;
    for (vpiHandle term; terms && (term = vpi_scan(terms));) {
        const int index = vpi_get(vpiTermIndex, term);
        if (index == 2) {
            s_vpi_value value = { .format = vpiScalarVal };
            vpi_get_value(term, &value);
            if (value.format == vpiScalarVal) enable = value.value.scalar;
            if (delay || !boundary ||
                (boundary->allow_indeterminate && (enable == vpiX || enable == vpiZ)))
                control = vpi_handle(vpiExpr, term);
            continue;
        }
        vpiHandle connection = vpi_handle(vpiExpr, term);
        if (!connection) continue;
        if (index == 1 - here && is_resolved_wire(connection, vpi_get(vpiType, connection)) &&
            vpi_get(vpiSize, connection) == 1) {
            if (remote) vpi_free_object(remote);
            remote = connection;
            continue;
        }
        if (index == here) matched = vpi_compare_objects(connection, net);
        vpi_free_object(connection);
    }
    const int known_control = enable == vpi0 || enable == vpi1;
    int known = matched && remote && (unconditional || (!boundary ? control != NULL : known_control));
    int conducting = !boundary || unconditional || enable == (active_high ? vpi1 : vpi0);
    if (matched && remote && boundary && !unconditional) {
        if (!delay && !known_control) {
            known = try_indeterminate_switch(primitive, control, enable, boundary, &conducting,
                                             active_high ? '1' : '0');
        } else if (delay) {
            const int sampled = sampled_switch_state(primitive, boundary, time, &conducting);
            known = sampled > 0;
            if (sampled < 0)
                known = try_indeterminate_switch(primitive, control, enable, boundary, &conducting, 0);
            if (sampled == 0 && known_control && !boundary->at_slot_end)
                known = delayed_switch_state(primitive, control, enable, &conducting, boundary, time);
        }
    }
    if (known && switch_control) *switch_control = control;
    else if (control) vpi_free_object(control);
    if (delay) vpi_free_object(delay);
    if (known && conducting) {
        *peer = remote;
        *switch_handle = primitive;
    } else {
        vpi_free_object(primitive);
        if (remote) vpi_free_object(remote);
    }
    return known;
}

struct DriverNetwork {
    vpiHandle nets[MAX_RECORDED_NETS];
    // Zero means no edge, one is nonresistive and two is resistive.
    unsigned char edges[MAX_RECORDED_NETS][MAX_RECORDED_NETS];
    vpiHandle switches[MAX_RECORDED_NETS][MAX_RECORDED_NETS];
    size_t count;
    unsigned int witnessed;
};

struct DriverRoutes {
    char nets[MAX_RECORDED_NETS][MAX_RECORDED_ROUTE_TEXT + 1];
    struct {
        char name[MAX_RECORDED_ROUTE_TEXT + 1];
        char file[MAX_RECORDED_ROUTE_TEXT + 1];
        const char *kind;
        int line;
        size_t next;
        char control[MAX_RECORDED_ROUTE_TEXT + 1];
        char control_value;
        char control_requires;
    } hops[MAX_RECORDED_NETS];
    struct UncertainSwitch alternatives[MAX_RECORDED_NETS - 1];
    size_t alternative_count;
    size_t count;
    unsigned int hop_mask;
    size_t uncertain_count;
    struct DefiniteContention *definite;
};

struct DefiniteContention {
    struct ContinuousDriverSample samples[MAX_RECORDED_DRIVERS];
    struct DriverRoutes routes;
    size_t count;
};

static const char *switch_kind(vpiHandle primitive);
static int copy_vpi_string(char *target, size_t capacity, int property, vpiHandle object);

static void record_uncertain_endpoints(struct SwitchBoundary *boundary, vpiHandle primitive,
                                      size_t from, size_t to) {
    if (!boundary->uncertain_count || boundary->open_indeterminate) return;
    const char *name = vpi_get_str(vpiFullName, primitive);
    for (size_t index = 0; name && index < boundary->uncertain_count; ++index) {
        struct UncertainSwitch *candidate = &boundary->uncertain[index];
        if (candidate->kind || strcmp(candidate->name, name)) continue;
        candidate->from = from;
        candidate->to = to;
        candidate->kind = switch_kind(primitive);
        candidate->line = vpi_get(vpiLineNo, primitive);
        if (candidate->line < 1 ||
            !copy_vpi_string(candidate->file, sizeof(candidate->file), vpiFile, primitive))
            candidate->line = 0;
        break;
    }
}

static int append_continuous_drivers(struct DriverNetwork *network, size_t local,
                                     struct ContinuousDriverSample *samples, size_t *count,
                                     struct SwitchBoundary *boundary, uint64_t time) {
    vpiHandle net = network->nets[local];
    const int assignment_type = vpi_get(vpiType, net) == vpiNetBit ? vpiContAssignBit : vpiContAssign;
    vpiHandle iterator = vpi_iterate(vpiDriver, net);
    if (!iterator) return 0;
    vpiHandle observed_ports[MAX_RECORDED_DRIVERS];
    size_t observed_count = 0;
    const size_t start = *count;
    for (vpiHandle driver; (driver = vpi_scan(iterator));) {
        const int driver_type = vpi_get(vpiType, driver);
        enum DriverKind kind = DRIVER_ASSIGN;
        if (driver_type == vpiPrimTerm && vpi_get(vpiDirection, driver) == vpiOutput)
            kind = DRIVER_PRIMITIVE;
        else if (driver_type == vpiPrimTerm && vpi_get(vpiDirection, driver) == vpiInout) {
            vpiHandle peer = NULL;
            vpiHandle switch_handle = NULL;
            int resistive;
            if (!switch_peer(driver, net, &peer, &switch_handle, &resistive, boundary, time, NULL)) {
                vpi_free_object(iterator);
                return 0;
            }
            if (!peer) continue;
            size_t index = 0;
            while (index < network->count && !vpi_compare_objects(network->nets[index], peer)) ++index;
            if (index < network->count) {
                vpi_free_object(peer);
            } else if (network->count == MAX_RECORDED_NETS) {
                vpi_free_object(peer);
                vpi_free_object(switch_handle);
                vpi_free_object(iterator);
                return 0;
            } else {
                network->nets[network->count++] = peer;
            }
            record_uncertain_endpoints(boundary, switch_handle, local, index);
            const unsigned char edge = resistive ? 2 : 1;
            const unsigned char old_edge = network->edges[local][index];
            if (!old_edge || edge < old_edge) {
                if (old_edge) vpi_free_object(network->switches[local][index]);
                network->edges[local][index] = network->edges[index][local] = edge;
                network->switches[local][index] = network->switches[index][local] = switch_handle;
            } else {
                vpi_free_object(switch_handle);
            }
            continue;
        }
        else if (assignment_type == vpiContAssign && driver_type == vpiPort &&
                 vpi_get(vpiDirection, driver) == vpiOutput && vpi_get(vpiSize, driver) == 1)
            kind = DRIVER_PORT;
        else if (driver_type != assignment_type) {
            vpi_free_object(iterator);
            return 0;
        }
        if (*count + observed_count >= MAX_RECORDED_DRIVERS) {
            vpi_free_object(iterator);
            return 0;
        }
        if (kind == DRIVER_PORT) {
            observed_ports[observed_count++] = driver;
        } else {
            if (!read_driver_sample(driver, kind, &samples[*count])) {
                vpi_free_object(iterator);
                return 0;
            }
            ++*count;
        }
    }
    if (observed_count) {
        vpiHandle ports[MAX_RECORDED_DRIVERS];
        size_t port_count = 0;
        if (!collect_output_ports(net, observed_ports, observed_count, ports, MAX_RECORDED_DRIVERS - *count, &port_count))
            return 0;
        for (size_t index = 0; index < port_count; ++index) {
            if (!read_driver_sample(ports[index], DRIVER_PORT, &samples[*count])) return 0;
            ++*count;
        }
    }
    const char *name = network->count > 1 ? vpi_get_str(vpiFullName, net) : NULL;
    for (size_t index = start; index < *count; ++index) {
        samples[index].net_index = local;
        samples[index].net[0] = '\0';
        if (name && *name && strlen(name) < sizeof(samples[index].net))
            strcpy(samples[index].net, name);
    }
    return 1;
}

static int reduced_drive_strength(int strength) {
    // IEEE 1800-2017 Table 28-8.
    switch (strength) {
    case vpiSupplyDrive:
    case vpiStrongDrive: return vpiPullDrive;
    case vpiPullDrive: return vpiWeakDrive;
    case vpiLargeCharge:
    case vpiWeakDrive: return vpiMediumCharge;
    case vpiMediumCharge: return vpiSmallCharge;
    default: return strength;
    }
}

static const char *switch_kind(vpiHandle primitive) {
    switch (vpi_get(vpiPrimType, primitive)) {
    case vpiTranPrim: return "tran";
    case vpiTranif0Prim: return "tranif0";
    case vpiTranif1Prim: return "tranif1";
    case vpiRtranPrim: return "rtran";
    case vpiRtranif0Prim: return "rtranif0";
    case vpiRtranif1Prim: return "rtranif1";
    default: return NULL;
    }
}

static int copy_vpi_string(char *target, size_t capacity, int property, vpiHandle object) {
    const char *value = vpi_get_str(property, object);
    if (!value || !*value || strlen(value) >= capacity) return 0;
    strcpy(target, value);
    return 1;
}

static void capture_driver_routes(const struct DriverNetwork *network, const size_t *parent,
                                  const struct ContinuousDriverSample *samples, size_t count,
                                  int prune_floating, struct DriverRoutes *routes) {
    unsigned int retained = (1u << network->count) - 1u;
    if (prune_floating) {
        retained = 1;
        for (size_t index = 0; index < count; ++index) {
            if (sample_has_drive(&samples[index])) retained |= 1u << samples[index].net_index;
        }
        // Keep both endpoints of any edge outside the strength tree.
        // Those branches could offer another route to a recorded driver.
        for (size_t from = 0; from < network->count; ++from) {
            for (size_t to = from + 1; to < network->count; ++to) {
                if (network->edges[from][to] && parent[from] != to && parent[to] != from)
                    retained |= (1u << from) | (1u << to);
            }
        }
        for (size_t index = 1; index < network->count; ++index) {
            if (!(retained & (1u << index))) continue;
            for (size_t hop = parent[index]; hop; hop = parent[hop])
                retained |= 1u << hop;
        }
    }
    for (size_t index = 0; index < network->count; ++index) {
        if (!(retained & (1u << index))) continue;
        if (!copy_vpi_string(routes->nets[index], sizeof(routes->nets[index]), vpiFullName, network->nets[index]))
            return;
        if (!index) continue;
        vpiHandle primitive = network->switches[index][parent[index]];
        if (!primitive) return;
        routes->hops[index].next = parent[index];
        routes->hops[index].control_value = 0;
        routes->hops[index].control_requires = 0;
        routes->hops[index].kind = switch_kind(primitive);
        if (!routes->hops[index].kind ||
            !copy_vpi_string(routes->hops[index].name, sizeof(routes->hops[index].name), vpiFullName, primitive))
            return;
        routes->hops[index].line = vpi_get(vpiLineNo, primitive);
        if (routes->hops[index].line < 1 ||
            !copy_vpi_string(routes->hops[index].file, sizeof(routes->hops[index].file), vpiFile, primitive))
            routes->hops[index].line = 0;
    }
    routes->count = network->count;
    routes->hop_mask = retained & ~1u;
}

static void apply_switch_strengths(const struct DriverNetwork *network, struct ContinuousDriverSample *samples,
                                   size_t count, int prune_floating, struct DriverRoutes *routes) {
    unsigned int distance[MAX_RECORDED_NETS];
    size_t parent[MAX_RECORDED_NETS] = { 0 };
    for (size_t index = 0; index < network->count; ++index)
        distance[index] = MAX_RECORDED_NETS * MAX_RECORDED_NETS;
    distance[0] = 0;
    // A resistive edge costs more than all hops of a simple path combined.
    // Among equally strong paths prefer fewer hops.
    for (size_t pass = 1; pass < network->count; ++pass) {
        for (size_t from = 0; from < network->count; ++from) {
            for (size_t to = 0; to < network->count; ++to) {
                const unsigned char edge = network->edges[from][to];
                if (!edge) continue;
                const unsigned int candidate = distance[from] + 1 + (edge - 1) * MAX_RECORDED_NETS;
                if (candidate < distance[to]) {
                    distance[to] = candidate;
                    parent[to] = from;
                }
            }
        }
    }
    for (size_t index = 0; index < count; ++index) {
        struct ContinuousDriverSample *sample = &samples[index];
        if (!sample->net_index) continue;
        const unsigned int reductions = distance[sample->net_index] / MAX_RECORDED_NETS;
        if (!reductions && sample->strength == vpiSupplyDrive)
            sample->strength = vpiStrongDrive;
        for (unsigned int step = 0; step < reductions; ++step)
            sample->strength = reduced_drive_strength(sample->strength);
    }
    if (routes) capture_driver_routes(network, parent, samples, count, prune_floating, routes);
}

static int collect_continuous_drivers(vpiHandle net, struct ContinuousDriverSample *samples,
                                      size_t *count, struct SwitchBoundary *boundary, uint64_t time,
                                      struct DriverRoutes *routes) {
    struct DriverNetwork network = { .nets = { net }, .count = 1 };
    int valid = 1;
    for (size_t index = 0; index < network.count; ++index) {
        if (!append_continuous_drivers(&network, index, samples, count, boundary, time)) {
            valid = 0;
            break;
        }
    }
    if (valid && network.count > 1)
        apply_switch_strengths(&network, samples, *count,
                               boundary->uncertain_count && !boundary->open_indeterminate, routes);
    for (size_t from = 0; from < network.count; ++from)
        for (size_t to = from; to < network.count; ++to)
            if (network.switches[from][to]) vpi_free_object(network.switches[from][to]);
    for (size_t index = 1; index < network.count; ++index) vpi_free_object(network.nets[index]);
    return valid;
}

static void strongest_drives(const struct ContinuousDriverSample *samples, size_t count, int strongest[2]) {
    strongest[0] = strongest[1] = vpiHiZ;
    for (size_t index = 0; index < count; ++index) {
        const struct ContinuousDriverSample *sample = &samples[index];
        if (sample->bit != 'z' && sample->strength > strongest[sample->bit - '0'])
            strongest[sample->bit - '0'] = sample->strength;
    }
}

static int matches_resolved_contention(const struct ContinuousDriverSample *samples, size_t count,
                                       const s_vpi_strengthval *resolved) {
    int strongest[2];
    strongest_drives(samples, count, strongest);
    return strongest[0] > vpiHiZ && strongest[0] == strongest[1] &&
        strongest[0] == resolved->s0 && strongest[1] == resolved->s1;
}

static int switch_drive_strengths(vpiHandle net, struct SwitchBoundary *boundary, uint64_t time, int strongest[2]) {
    struct ContinuousDriverSample samples[MAX_RECORDED_DRIVERS];
    size_t count = 0;
    if (!collect_continuous_drivers(net, samples, &count, boundary, time, NULL) || *boundary->name) return 0;
    strongest_drives(samples, count, strongest);
    return 1;
}

struct SwitchEndpoint {
    vpiHandle net;
    int minimum[2];
    int maximum[2];
};

static int read_switch_endpoint(struct SwitchEndpoint *endpoint, vpiHandle net) {
    s_vpi_value value = { .format = vpiStrengthVal };
    vpi_get_value(net, &value);
    if (value.format != vpiStrengthVal || !value.value.strength) return 0;
    const s_vpi_strengthval *resolved = value.value.strength;
    *endpoint = (struct SwitchEndpoint) {
        .net = net, .minimum = { vpiHiZ, vpiHiZ }, .maximum = { vpiHiZ, vpiHiZ },
    };
    switch (resolved->logic) {
    case vpiZ: return 1;
    case vpiX:
        if (resolved->s0 <= vpiHiZ || resolved->s0 != resolved->s1) return 0;
        endpoint->minimum[0] = endpoint->maximum[0] = resolved->s0;
        endpoint->minimum[1] = endpoint->maximum[1] = resolved->s1;
        return 1;
    case vpi0:
    case vpi1: {
        const int bit = resolved->logic == vpi1;
        const int strength = bit ? resolved->s1 : resolved->s0;
        if (strength <= vpiHiZ) return 0;
        endpoint->minimum[bit] = endpoint->maximum[bit] = strength;
        endpoint->maximum[!bit] = strength - 1;
        return 1;
    }
    default: return 0;
    }
}

struct SwitchSearch {
    struct SwitchBoundary *boundary;
    struct SwitchEndpoint *endpoints;
    size_t count;
    uint64_t time;
    unsigned int visited;
    unsigned int solution;
};

static int search_switch_configurations(struct SwitchSearch *search, unsigned int closed, unsigned int undecided) {
    if (++search->visited > MAX_SWITCH_SEARCH_NODES) return -1;
    struct SwitchBoundary *boundary = search->boundary;
    // Closing more edges can only add drivers or improve their best path.
    // Compare the two extremal configurations before exploring this branch.
    for (size_t index = 0; index < search->count; ++index) {
        const struct SwitchEndpoint *endpoint = &search->endpoints[index];
        int strengths[2];
        boundary->conducting_mask = closed;
        if (!switch_drive_strengths(endpoint->net, boundary, search->time, strengths)) return -1;
        if (strengths[0] > endpoint->maximum[0] || strengths[1] > endpoint->maximum[1]) return 0;
        if (undecided) {
            boundary->conducting_mask = closed | undecided;
            if (!switch_drive_strengths(endpoint->net, boundary, search->time, strengths)) return -1;
        }
        if (strengths[0] < endpoint->minimum[0] || strengths[1] < endpoint->minimum[1]) return 0;
    }
    if (!undecided) {
        search->solution = closed;
        return 1;
    }
    const unsigned int edge = undecided & (0u - undecided);
    const unsigned int rest = undecided & ~edge;
    const int open = search_switch_configurations(search, closed, rest);
    if (open < 0 || open > 1) return open;
    const int conducting = search_switch_configurations(search, closed | edge, rest);
    return conducting < 0 ? -1 : open + conducting;
}

static int collect_switch_endpoints(const struct WatchedDelayedSwitch *entry, vpiHandle *nets, size_t *count) {
    vpiHandle terms = vpi_iterate(vpiPrimTerm, entry->primitive);
    if (!terms) return 0;
    size_t endpoints = 0;
    for (vpiHandle term; (term = vpi_scan(terms));) {
        const int index = vpi_get(vpiTermIndex, term);
        vpiHandle net = index == 0 || index == 1 ? vpi_handle(vpiExpr, term) : NULL;
        vpi_free_object(term);
        if (!net) continue;
        ++endpoints;
        if (endpoints > 2) {
            vpi_free_object(net);
            vpi_free_object(terms);
            return 0;
        }
        size_t existing = 0;
        while (existing < *count && !vpi_compare_objects(nets[existing], net)) ++existing;
        if (existing == *count) nets[(*count)++] = net;
        else vpi_free_object(net);
    }
    return endpoints == 2;
}

static int resolve_switch_deadlines(struct WatchedDelayedSwitch *entries, struct SwitchBoundary *boundary,
                                   uint64_t time, vpiHandle witness) {
    boundary->settled_switches = entries;
    for (struct WatchedDelayedSwitch *entry = entries; entry; entry = entry->next) {
        if (!entry->deadline_collision && (boundary->at_slot_end ||
            (entry->effective_tick != time && (!entry->timer || entry->due != time)))) continue;
        if (boundary->candidate_count == MAX_RECORDED_NETS - 1 || entry->delay_unavailable ||
            entry->conduction == SWITCH_INDETERMINATE || entry->requested == SWITCH_INDETERMINATE) return 0;
        boundary->candidates[boundary->candidate_count++] = entry;
    }
    if (!boundary->candidate_count && !witness) return 1;

    vpiHandle nets[2 * (MAX_RECORDED_NETS - 1) + 1];
    size_t count = 0;
    if (witness) nets[count++] = witness;
    int found = 0;
    struct SwitchEndpoint endpoints[sizeof(nets) / sizeof(nets[0])];
    for (size_t index = 0; index < boundary->candidate_count; ++index)
        if (!collect_switch_endpoints(boundary->candidates[index], nets, &count)) goto done;
    for (size_t index = 0; index < count; ++index)
        if (!read_switch_endpoint(&endpoints[index], nets[index])) goto done;
    struct SwitchSearch search = { .boundary = boundary, .endpoints = endpoints, .count = count, .time = time };
    found = search_switch_configurations(&search, 0, (1u << boundary->candidate_count) - 1u) == 1;
    boundary->conducting_mask = search.solution;
done:
    for (size_t index = witness ? 1 : 0; index < count; ++index) vpi_free_object(nets[index]);
    return found;
}

static int annotate_uncertain_routes(struct DriverRoutes *routes, const struct SwitchBoundary *boundary,
                                     const struct ContinuousDriverSample *samples, size_t count,
                                     int fixed_strengths[2]) {
    unsigned int uncertain = 0;
    unsigned int mapped = 0;
    for (size_t hop = 1; hop < routes->count; ++hop) {
        if (!(routes->hop_mask & (1u << hop))) continue;
        for (size_t index = 0; index < boundary->uncertain_count; ++index) {
            const struct UncertainSwitch *candidate = &boundary->uncertain[index];
            if (strcmp(routes->hops[hop].name, candidate->name)) continue;
            strcpy(routes->hops[hop].control, candidate->control);
            routes->hops[hop].control_value = candidate->value;
            routes->hops[hop].control_requires = candidate->requires;
            uncertain |= 1u << hop;
            mapped |= 1u << index;
            ++routes->uncertain_count;
            break;
        }
    }
    for (size_t index = 0; index < boundary->uncertain_count; ++index) {
        if (mapped & (1u << index)) continue;
        struct UncertainSwitch alternate = boundary->uncertain[index];
        if (!alternate.kind || alternate.from >= routes->count || alternate.to >= routes->count) return 0;
        const unsigned int retained = routes->hop_mask | 1u;
        if (!(retained & (1u << alternate.from)) || !(retained & (1u << alternate.to))) continue;
        if (alternate.from < routes->count && alternate.to < routes->count &&
            alternate.to && routes->hops[alternate.to].next == alternate.from) {
            const size_t parent = alternate.from;
            alternate.from = alternate.to;
            alternate.to = parent;
        }
        if (!alternate.from || alternate.from >= routes->count ||
            routes->hops[alternate.from].next != alternate.to ||
            !routes->hops[alternate.from].control_value) return 0;
        // Strength resolution used the strongest available edge. Keep every
        // observed parallel branch as a possible path with its original kind.
        routes->alternatives[routes->alternative_count++] = alternate;
    }
    if (__builtin_popcount(routes->hop_mask) + routes->alternative_count >= MAX_RECORDED_NETS) return 0;
    unsigned int used = 0;
    fixed_strengths[0] = fixed_strengths[1] = vpiHiZ;
    for (size_t index = 0; index < count; ++index) {
        if (!sample_has_drive(&samples[index])) continue;
        unsigned int path = 0;
        for (size_t hop = samples[index].net_index; hop; hop = routes->hops[hop].next)
            path |= 1u << hop;
        const int bit = samples[index].bit - '0';
        if (!(path & uncertain) && samples[index].strength > fixed_strengths[bit])
            fixed_strengths[bit] = samples[index].strength;
        used |= path;
    }
    return uncertain && (used & uncertain) == uncertain;
}

static size_t read_continuous_drivers(vpiHandle net, struct ContinuousDriverSample *samples, struct DriverRoutes *routes,
                                      const struct WatchedDelayedSwitch *settled_switches, int at_slot_end) {
    const uint64_t time = tick();
    size_t count = 0;
    struct SwitchBoundary boundary = {
        .settled_switches = settled_switches, .at_slot_end = at_slot_end,
        .allow_indeterminate = 1,
    };
    routes->count = 0;
    routes->uncertain_count = 0;
    routes->alternative_count = 0;
    routes->definite = NULL;
    if (!collect_continuous_drivers(net, samples, &count, &boundary, time, routes)) return 0;
    if (boundary.uncertain_count) {
        if (*boundary.name) return 0;
        s_vpi_value value = { .format = vpiStrengthVal };
        vpi_get_value(net, &value);
        if (value.format != vpiStrengthVal || !value.value.strength) return 0;
        const s_vpi_strengthval resolved = *value.value.strength;
        int strongest[2];
        strongest_drives(samples, count, strongest);
        // VCS exposes the bounds of an ambiguous switch drive in reverse
        // polarity order, including when both polarities can reach the net.
        if (resolved.logic != vpiX || resolved.s0 != strongest[1] || resolved.s1 != strongest[0]) return 0;
        struct ContinuousDriverSample open[MAX_RECORDED_DRIVERS];
        size_t open_count = 0;
        boundary.open_indeterminate = 1;
        if (!collect_continuous_drivers(net, open, &open_count, &boundary, time, NULL) || *boundary.name)
            return 0;
        int definite[2];
        strongest_drives(open, open_count, definite);
        const int fixed_contention = definite[0] == definite[1] && definite[0] != vpiHiZ;
        if (fixed_contention && definite[0] == resolved.s0 && definite[1] == resolved.s1) {
            // The fixed pair must explain both observed strengths even when
            // the uncertain routes are included in the strength envelope.
            count = 0;
            routes->count = 0;
            return collect_continuous_drivers(net, samples, &count, &boundary, time, routes) ? count : 0;
        }
        if ((at_slot_end && !fixed_contention) || (strongest[0] == vpiHiZ && strongest[1] == vpiHiZ)) return 0;
        if (definite[0] != definite[1]) {
            // With the uncertain switches removed, a definite drive wins.
            // An opposite drive must be able to reach at least that strength.
            const int winner = definite[1] > definite[0];
            if (strongest[!winner] < definite[winner]) return 0;
        }
        int fixed_strengths[2];
        if (!annotate_uncertain_routes(routes, &boundary, samples, count, fixed_strengths)) return 0;
        if (fixed_contention && (fixed_strengths[0] != definite[0] || fixed_strengths[1] != definite[1])) {
            // With the shorter uncertain path open, drivers can still reach the
            // target through a different route and with a different strength.
            struct DefiniteContention *fixed = calloc(1, sizeof(*fixed));
            if (!fixed) return 0;
            if (!collect_continuous_drivers(net, fixed->samples, &fixed->count, &boundary, time, &fixed->routes) ||
                *boundary.name || fixed->routes.count < 2) {
                free(fixed);
                return 0;
            }
            int rebuilt[2];
            strongest_drives(fixed->samples, fixed->count, rebuilt);
            if (rebuilt[0] != definite[0] || rebuilt[1] != definite[1]) {
                free(fixed);
                return 0;
            }
            routes->definite = fixed;
        }
        // The route tree excludes dead ends with only high-impedance samples.
        // Preserve observations at the target and along the retained routes.
        const unsigned int retained = routes->hop_mask | 1u;
        size_t retained_count = 0;
        for (size_t index = 0; index < count; ++index) {
            if (retained & (1u << samples[index].net_index)) samples[retained_count++] = samples[index];
        }
        return retained_count;
    }
    if (*boundary.name) {
        s_vpi_value value = { .format = vpiStrengthVal };
        vpi_get_value(net, &value);
        if (value.format != vpiStrengthVal || !value.value.strength) return 0;
        const s_vpi_strengthval resolved = *value.value.strength;
        if (resolved.logic != vpiX || !matches_resolved_contention(samples, count, &resolved)) return 0;
        struct ContinuousDriverSample alternate[MAX_RECORDED_DRIVERS];
        size_t alternate_count = 0;
        boundary.invert = 1;
        if (!collect_continuous_drivers(net, alternate, &alternate_count, &boundary, time, NULL) ||
            matches_resolved_contention(alternate, alternate_count, &resolved)) return 0;
    }
    return count;
}

static void write_driver_samples(FILE *stream, const struct ContinuousDriverSample *samples, size_t count) {
    fputc('[', stream);
    for (size_t index = 0; index < count; ++index) {
        fprintf(stream, "%s{\"value\":\"%c\",\"strength\":%d,\"line\":%d,\"file\":",
                index ? "," : "", samples[index].bit, samples[index].strength, samples[index].line);
        write_json_string(stream, samples[index].file);
        if (samples[index].kind == DRIVER_PRIMITIVE) {
            fputs(",\"kind\":\"primitive\"", stream);
            if (*samples[index].port) {
                fputs(",\"primitive\":", stream);
                write_json_string(stream, samples[index].port);
            }
        }
        if (samples[index].kind == DRIVER_PORT) {
            fputs(",\"kind\":\"port\",\"port\":", stream);
            write_json_string(stream, samples[index].port);
        }
        if (*samples[index].net) {
            fputs(",\"net\":", stream);
            write_json_string(stream, samples[index].net);
        }
        if (samples[index].source_strength != samples[index].strength)
            fprintf(stream, ",\"sourceStrength\":%d", samples[index].source_strength);
        fputc('}', stream);
    }
    fputc(']', stream);
}

static void write_driver_routes(FILE *stream, const struct DriverRoutes *routes) {
    if (routes->count < 2 || !routes->hop_mask) return;
    fputs(",\"switchRoutes\":[", stream);
    const unsigned int first = routes->hop_mask & (0u - routes->hop_mask);
    for (size_t index = 1; index < routes->count; ++index) {
        const unsigned int hop = 1u << index;
        if (!(routes->hop_mask & hop)) continue;
        fputs(hop == first ? "{\"from\":" : ",{\"from\":", stream);
        write_json_string(stream, routes->nets[index]);
        fputs(",\"to\":", stream);
        write_json_string(stream, routes->nets[routes->hops[index].next]);
        fputs(",\"name\":", stream);
        write_json_string(stream, routes->hops[index].name);
        fputs(",\"kind\":", stream);
        write_json_string(stream, routes->hops[index].kind);
        if (routes->hops[index].control_value) {
            fputs(",\"control\":", stream);
            write_json_string(stream, routes->hops[index].control);
            fprintf(stream, ",\"controlValue\":\"%c\"", routes->hops[index].control_value);
            if (routes->hops[index].control_requires)
                fprintf(stream, ",\"controlRequires\":\"%c\"", routes->hops[index].control_requires);
        }
        if (routes->hops[index].line) {
            fprintf(stream, ",\"line\":%d,\"file\":", routes->hops[index].line);
            write_json_string(stream, routes->hops[index].file);
        }
        fputc('}', stream);
    }
    for (size_t index = 0; index < routes->alternative_count; ++index) {
        const struct UncertainSwitch *alternate = &routes->alternatives[index];
        fputs(",{\"from\":", stream);
        write_json_string(stream, routes->nets[alternate->from]);
        fputs(",\"to\":", stream);
        write_json_string(stream, routes->nets[alternate->to]);
        fputs(",\"name\":", stream);
        write_json_string(stream, alternate->name);
        fputs(",\"kind\":", stream);
        write_json_string(stream, alternate->kind);
        fputs(",\"control\":", stream);
        write_json_string(stream, alternate->control);
        fprintf(stream, ",\"controlValue\":\"%c\"", alternate->value);
        if (alternate->requires)
            fprintf(stream, ",\"controlRequires\":\"%c\"", alternate->requires);
        if (alternate->line) {
            fprintf(stream, ",\"line\":%d,\"file\":", alternate->line);
            write_json_string(stream, alternate->file);
        }
        fputc('}', stream);
    }
    fputc(']', stream);
    if (routes->definite) {
        const struct DefiniteContention *fixed = routes->definite;
        fputs(",\"definiteContention\":{\"drivers\":", stream);
        write_driver_samples(stream, fixed->samples, fixed->count);
        write_driver_routes(stream, &fixed->routes);
        fputc('}', stream);
    }
}

static int64_t read_packed_range(vpiHandle range, struct PackedRange *bounds);

static void write_continuous_drivers(FILE *stream, const struct Watch *watch, const char *bits) {
    if (!is_resolved_wire(watch->object, vpi_get(vpiType, watch->object))) return;

    struct ContinuousDriverSample samples[MAX_RECORDED_DRIVERS];
    struct DriverRoutes routes;
    if (watch->width == 1) {
        const size_t count = read_continuous_drivers(watch->object, samples, &routes,
            watch->driver_bits ? watch->driver_bits[0].delayed_switches : NULL, 0);
        if (count >= 2 || (count && routes.uncertain_count)) {
            fputs(",\"continuousDrivers\":", stream);
            write_driver_samples(stream, samples, count);
            write_driver_routes(stream, &routes);
        }
        free(routes.definite);
        return;
    }

    struct PackedRange range;
    if (read_packed_range(watch->object, &range) != watch->width) return;
    const int step = range.left <= range.right ? 1 : -1;
    size_t written = 0;
    for (int offset = 0; offset < watch->width && written < MAX_RECORDED_DRIVER_BITS; ++offset) {
        if (bits[offset] != 'x') continue;
        vpiHandle bit = vpi_handle_by_index(watch->object, range.left + step * offset);
        if (!bit) continue;
        const size_t count = vpi_get(vpiType, bit) == vpiNetBit
            ? read_continuous_drivers(bit, samples, &routes,
                watch->driver_bits ? watch->driver_bits[offset].delayed_switches : NULL, 0) : 0;
        vpi_free_object(bit);
        if (count < 2 && (!count || !routes.uncertain_count)) continue;
        fputs(written++ ? "," : ",\"continuousDriverBits\":[", stream);
        fprintf(stream, "{\"offset\":%d,\"drivers\":", offset);
        write_driver_samples(stream, samples, count);
        write_driver_routes(stream, &routes);
        free(routes.definite);
        fputc('}', stream);
    }
    if (written) fputc(']', stream);
}

// Read the simulator once per callback. A live session can simultaneously
// save JSONL and stream the same event (including its ordinal) to the debugger.
struct WatchEvent {
    FILE *stream;
    char *buffer;
    size_t size;
};

static FILE *begin_watch_event(struct WatchEvent *event, const struct Watch *watch,
                               const char *kind, uint64_t time, const char *bits) {
    FILE *stream = recording;
    if (live && (recording || record_drivers)) {
        stream = open_memstream(&event->buffer, &event->size);
        if (!stream) {
            recording_failed("cannot buffer live event for", watch->path);
            return NULL;
        }
    } else if (live) {
        stream = stdout;
        fputs("wave-workbench {\"execution\":", stream);
    }
    event->stream = stream;
    fprintf(stream, "{\"tick\":\"%" PRIu64 "\",\"ordinal\":%" PRIu64
            ",\"kind\":\"%s\",\"instance\":\"%.*s\",\"signal\":\"%s\",\"value\":\"%s\"",
            time, ordinal, kind, (int)(watch->signal - watch->path - 1), watch->path, watch->signal, bits);
    return stream;
}

static int finish_watch_event(struct WatchEvent *event, int with_sample) {
    FILE *stream = event->stream;
    fputc('}', stream);
    int ok = !ferror(stream);
    if (stream != recording && stream != stdout) {
        if (fclose(stream) != 0) ok = 0;
        if (ok && recording) ok = fwrite(event->buffer, 1, event->size, recording) == event->size;
        if (ok) {
            fputs("wave-workbench {\"execution\":", stdout);
            ok = fwrite(event->buffer, 1, event->size, stdout) == event->size;
        }
        free(event->buffer);
    }
    if (ok && recording) ok = fputc('\n', recording) != EOF && !ferror(recording);
    if (ok && live) {
        if (with_sample) {
            fputs(",\"conditionValues\":", stdout);
            write_sampled_values(stdout);
        }
        ok = fputs("}\n", stdout) != EOF && !ferror(stdout);
    }
    if (ok) ++ordinal;
    else recording_failed("cannot write watched signal event", "");
    return ok;
}

static char *driver_snapshot(struct WatchedDriverBit *bit, const struct ContinuousDriverSample *samples,
                             size_t count, const struct DriverRoutes *routes) {
    char *next = NULL;
    size_t length = 0;
    FILE *stream = open_memstream(&next, &length);
    if (!stream) {
        recording_failed("cannot compare settled drivers for", bit->watch->path);
        return NULL;
    }
    write_driver_samples(stream, samples, count);
    write_driver_routes(stream, routes);
    const int written = !ferror(stream);
    if (fclose(stream) != 0 || !written) {
        free(next);
        recording_failed("cannot compare settled drivers for", bit->watch->path);
        return NULL;
    }
    return next;
}

static void flush_slot_drivers(struct WatchedDriverBit *bit, int offset, uint64_t time,
                               const char *bits, const char *settled) {
    const size_t count = bit->slot_driver_count;
    if (settled && count > 1 && count <= MAX_SLOT_DRIVER_SAMPLES &&
        !strcmp(settled, bit->slot_drivers[count - 1])) {
        for (size_t index = 0; index < count; ++index) {
            const struct Watch *watch = bit->watch;
            struct WatchEvent event = { 0 };
            FILE *stream = begin_watch_event(&event, watch, "contention-sampled", time, bits);
            if (!stream) break;
            if (watch->width == 1) fputs(",\"continuousDrivers\":", stream);
            else fprintf(stream, ",\"continuousDriverBits\":[{\"offset\":%d,\"drivers\":", offset);
            fputs(bit->slot_drivers[index], stream);
            if (watch->width > 1) fputs("}]", stream);
            if (!finish_watch_event(&event, 0)) break;
        }
    }
    for (size_t index = 0; index < count && index < MAX_SLOT_DRIVER_SAMPLES; ++index)
        free(bit->slot_drivers[index]);
    bit->slot_driver_count = 0;
}

static PLI_INT32 on_settled_driver_change(p_cb_data callback) {
    struct Watch *watch = (struct Watch *)callback->user_data;
    watch->driver_sample_pending = 0;
    if (failed || !ready) return 0;
    const uint64_t time = tick();
    const char *value = packed_value(watch);
    if (!value) return 0;
    char bits[MAX_PACKED_WIDTH + 1];
    strcpy(bits, value);
    size_t written = 0;
    struct WatchEvent event = { 0 };
    for (int offset = 0; offset < watch->width; ++offset) {
        struct WatchedDriverBit *bit = &watch->driver_bits[offset];
        if (!bit->pending) continue;
        bit->pending = 0;
        struct SwitchBoundary boundary = { .at_slot_end = 1 };
        const int resolved_deadlines = !bit->forced &&
            resolve_switch_deadlines(bit->delayed_switches, &boundary, time, NULL);
        if (resolved_deadlines)
            for (size_t index = 0; index < boundary.candidate_count; ++index)
                boundary.candidates[index]->conduction = (boundary.conducting_mask >> index) & 1u;
        for (struct WatchedDelayedSwitch *entry = bit->delayed_switches; entry; entry = entry->next) {
            if (!entry->deadline_collision) continue;
            if (!resolved_deadlines) entry->conduction = SWITCH_UNOBSERVED;
            entry->deadline_collision = 0;
        }
        if (bit->forced || bits[offset] != 'x') {
            flush_slot_drivers(bit, offset, time, bits, NULL);
            free(bit->settled_drivers);
            bit->settled_drivers = NULL;
            continue;
        }
        if (!bit->switch_network && bit->net_change_tick == time) continue;
        struct ContinuousDriverSample samples[MAX_RECORDED_DRIVERS];
        struct DriverRoutes routes;
        const size_t count = read_continuous_drivers(bit->net, samples, &routes, bit->delayed_switches, 1);
        s_vpi_value resolved = { .format = vpiStrengthVal };
        vpi_get_value(bit->net, &resolved);
        if (count < 2 || resolved.format != vpiStrengthVal || !resolved.value.strength ||
            resolved.value.strength->logic != vpiX ||
            (!routes.uncertain_count && !matches_resolved_contention(samples, count, resolved.value.strength))) {
            flush_slot_drivers(bit, offset, time, bits, NULL);
            free(routes.definite);
            continue;
        }
        if (bit->switch_network) {
            char *next = driver_snapshot(bit, samples, count, &routes);
            const int captured = next && bit->net_change_tick != time && bit->slot_driver_count > 1 &&
                bit->slot_driver_count <= MAX_SLOT_DRIVER_SAMPLES &&
                !strcmp(next, bit->slot_drivers[bit->slot_driver_count - 1]);
            // Finish the combined settled record before writing separate snapshots.
            if (captured && written) {
                if (watch->width > 1) fputc(']', event.stream);
                finish_watch_event(&event, 0);
                written = 0;
            }
            flush_slot_drivers(bit, offset, time, bits, captured ? next : NULL);
            if (!next) {
                free(routes.definite);
                continue;
            }
            const int changed = !bit->settled_drivers || strcmp(bit->settled_drivers, next);
            free(bit->settled_drivers);
            bit->settled_drivers = next;
            if (!changed || captured) {
                free(routes.definite);
                continue;
            }
        }
        if (bit->net_change_tick == time || written == MAX_RECORDED_DRIVER_BITS) {
            free(routes.definite);
            continue;
        }
        if (!written && !begin_watch_event(&event, watch, "contention-sampled", time, bits)) {
            free(routes.definite);
            return 0;
        }
        FILE *stream = event.stream;
        if (watch->width == 1) {
            fputs(",\"continuousDrivers\":", stream);
        } else {
            fputs(written ? "," : ",\"continuousDriverBits\":[", stream);
            fprintf(stream, "{\"offset\":%d,\"drivers\":", offset);
        }
        write_driver_samples(stream, samples, count);
        write_driver_routes(stream, &routes);
        free(routes.definite);
        if (watch->width > 1) fputc('}', stream);
        ++written;
    }
    if (!written) return 0;
    if (watch->width > 1) fputc(']', event.stream);
    finish_watch_event(&event, 0);
    return 0;
}

static void schedule_driver_sample(struct WatchedDriverBit *bit) {
    struct Watch *watch = bit->watch;
    if (failed || !ready || !bit->registered) return;
    bit->pending = 1;
    if (watch->driver_sample_pending) return;
    s_cb_data end_of_slot = {
        .reason = cbReadOnlySynch, .cb_rtn = on_settled_driver_change,
        .time = &zero_delay, .user_data = (PLI_BYTE8 *)watch,
    };
    vpiHandle registration = vpi_register_cb(&end_of_slot);
    if (!registration)
        recording_failed("settled driver callback unavailable for", watch->path);
    else {
        watch->driver_sample_pending = 1;
        vpi_free_object(registration);
    }
}

static PLI_INT32 on_driver_change(p_cb_data callback) {
    schedule_driver_sample((struct WatchedDriverBit *)callback->user_data);
    return 0;
}

static PLI_INT32 on_switch_endpoint_change(p_cb_data callback) {
    struct WatchedDriverBit *bit = (struct WatchedDriverBit *)callback->user_data;
    struct Watch *watch = bit->watch;
    if (failed || !ready || !bit->registered || bit->forced ||
        bit->value != 'x' || !bit->settled_drivers || bit->slot_driver_count > MAX_SLOT_DRIVER_SAMPLES) return 0;
    const uint64_t time = tick();
    if (bit->net_change_tick == time) return 0;
    // An endpoint change is observable after the simulator applies the switch.
    // Check both the endpoint and the held net against their resolved strengths.
    struct SwitchBoundary boundary = { 0 };
    if (!resolve_switch_deadlines(bit->delayed_switches, &boundary, time, callback->obj)) return 0;
    struct ContinuousDriverSample samples[MAX_RECORDED_DRIVERS];
    struct DriverRoutes routes = { 0 };
    size_t count = 0;
    if (!collect_continuous_drivers(bit->net, samples, &count, &boundary, time, &routes) ||
        count < 2 || *boundary.name) return 0;
    s_vpi_value value = { .format = vpiStrengthVal };
    vpi_get_value(bit->net, &value);
    if (value.format != vpiStrengthVal || !value.value.strength || value.value.strength->logic != vpiX ||
        !matches_resolved_contention(samples, count, value.value.strength)) return 0;
    char *next = driver_snapshot(bit, samples, count, &routes);
    if (!next) return 0;
    const size_t index = bit->slot_driver_count;
    const char *previous = index ? bit->slot_drivers[index - 1] : bit->settled_drivers;
    if (!strcmp(previous, next) || index == MAX_SLOT_DRIVER_SAMPLES) {
        if (strcmp(previous, next)) ++bit->slot_driver_count;
        free(next);
        return 0;
    }
    if (!bit->slot_drivers) bit->slot_drivers = calloc(MAX_SLOT_DRIVER_SAMPLES, sizeof(*bit->slot_drivers));
    if (!bit->slot_drivers) {
        free(next);
        recording_failed("cannot allocate switch driver observations for", watch->path);
        return 0;
    }
    bit->slot_drivers[bit->slot_driver_count++] = next;
    schedule_driver_sample(bit);
    return 0;
}

static int register_driver_callback(struct WatchedDriverBit *bit, vpiHandle object, int format,
                                    PLI_INT32 (*observe)(p_cb_data)) {
    s_vpi_value value = { .format = format };
    s_cb_data change = {
        .reason = cbValueChange, .cb_rtn = observe, .obj = object,
        .time = &zero_delay, .value = &value, .user_data = (PLI_BYTE8 *)bit,
    };
    vpiHandle registration = vpi_register_cb(&change);
    if (!registration) return 0;
    vpi_free_object(registration);
    return 1;
}

static PLI_INT32 on_delayed_switch_deadline(p_cb_data callback) {
    struct WatchedDelayedSwitch *entry = (struct WatchedDelayedSwitch *)callback->user_data;
    if (entry->timer) vpi_free_object(entry->timer);
    entry->timer = NULL;
    if (entry->conduction == entry->requested) return 0;
    entry->prior_conduction = entry->conduction;
    entry->conduction = entry->requested;
    entry->effective_tick = tick();
    schedule_driver_sample(entry->bit);
    return 0;
}

static int update_delayed_switch(struct WatchedDelayedSwitch *entry, int value) {
    if (entry->delay_unavailable) return 1;
    const enum SwitchConduction target = value == vpi0 || value == vpi1
        ? (value == (entry->active_high ? vpi1 : vpi0) ? SWITCH_CLOSED : SWITCH_OPEN)
        : SWITCH_INDETERMINATE;
    if (target == entry->requested) return 1;
    const uint64_t time = tick();
    const int pending_deadline = entry->timer && entry->due == time;
    const int applied_deadline = entry->effective_tick == time;
    if (entry->timer) {
        if (!vpi_remove_cb(entry->timer)) return 0;
        entry->timer = NULL;
    }
    entry->requested = target;
    if (pending_deadline || applied_deadline) {
        // Keep reconciling the same slot as controls reverse. The last edge
        // also determines the deadline to retain if the switch still differs.
        entry->deadline_collision = 1;
        schedule_driver_sample(entry->bit);
    }
    if (target == entry->conduction && !entry->deadline_collision) return 1;
    uint64_t duration, other;
    // Consume the last delay observation before this edge. Reading the
    // expression here can see a later assignment in the same VCS time slot.
    const int use_both_delays = target == SWITCH_INDETERMINATE || entry->conduction == SWITCH_UNOBSERVED;
    const int primary = target == SWITCH_INDETERMINATE ? SWITCH_OPEN : target;
    if (!switch_delay_ticks(&entry->delays, primary, &duration) ||
        (use_both_delays && !switch_delay_ticks(&entry->delays, 1 - primary, &other))) {
        entry->conduction = -1;
        entry->delay_unavailable = 1;
        return 1;
    }
    if (use_both_delays && (target == SWITCH_INDETERMINATE ? other < duration : other > duration))
        duration = other;
    if (duration > UINT64_MAX - time) {
        entry->conduction = -1;
        entry->delay_unavailable = 1;
        return 1;
    }
    if (!duration) {
        if (entry->conduction != target) {
            entry->prior_conduction = entry->conduction;
            entry->effective_tick = time;
        }
        entry->conduction = target;
        entry->deadline_collision = 0;
        schedule_driver_sample(entry->bit);
        return 1;
    }
    entry->due = time + duration;
    entry->delay_time = (s_vpi_time) {
        .type = vpiSimTime, .high = (uint32_t)(duration >> 32), .low = (uint32_t)duration,
    };
    s_cb_data timer = {
        .reason = cbAfterDelay, .cb_rtn = on_delayed_switch_deadline,
        .time = &entry->delay_time, .user_data = (PLI_BYTE8 *)entry,
    };
    entry->timer = vpi_register_cb(&timer);
    return entry->timer != NULL;
}

static PLI_INT32 on_delayed_switch_control(p_cb_data callback) {
    struct WatchedDelayedSwitch *entry = (struct WatchedDelayedSwitch *)callback->user_data;
    if (!failed && ready && entry->bit->registered &&
        (!callback->value || callback->value->format != vpiScalarVal ||
            !update_delayed_switch(entry, callback->value->value.scalar)))
        recording_failed("cannot schedule delayed switch evidence for", entry->bit->watch->path);
    return 0;
}

static PLI_INT32 on_switch_delay_change(p_cb_data callback) {
    struct SwitchDelayOperand *operand = (struct SwitchDelayOperand *)callback->user_data;
    operand->valid = read_switch_operand(operand, &operand->ticks);
    return 0;
}

static int observe_switch_delays(struct SwitchDelays *delays) {
    for (size_t index = 0; index < 2; ++index) {
        struct SwitchDelayOperand *operand = &delays->operand[index];
        if (!operand->dynamic) continue;
        operand->valid = read_switch_operand(operand, &operand->ticks);
        s_vpi_value value = { .format = vpiSuppressVal };
        s_cb_data change = {
            .reason = cbValueChange, .cb_rtn = on_switch_delay_change, .obj = operand->expression,
            .time = &zero_delay, .value = &value, .user_data = (PLI_BYTE8 *)operand,
        };
        vpiHandle registration = vpi_register_cb(&change);
        if (!registration) return 0;
        vpi_free_object(registration);
    }
    return 1;
}

static int register_delayed_switch(struct WatchedDriverBit *bit, vpiHandle terminal, vpiHandle control,
                                   int control_type) {
    struct WatchedDelayedSwitch *entry = calloc(1, sizeof(*entry));
    if (!entry) return 0;
    vpiHandle primitive = vpi_handle(vpiPrimitive, terminal);
    if (!primitive || !copy_vpi_string(entry->name, sizeof(entry->name), vpiFullName, primitive) ||
        !init_switch_delays(primitive, &entry->delays)) {
        if (primitive) vpi_free_object(primitive);
        release_switch_delays(&entry->delays);
        free(entry);
        return 0;
    }
    const int type = vpi_get(vpiPrimType, primitive);
    entry->primitive = primitive;
    entry->active_high = type == vpiTranif1Prim || type == vpiRtranif1Prim;
    entry->bit = bit;
    entry->conduction = -1;
    entry->requested = -1;
    entry->effective_tick = UINT64_MAX;
    s_vpi_value value = { .format = vpiScalarVal };
    if (control_type != vpiConstant) {
        s_cb_data change = {
            .reason = cbValueChange, .cb_rtn = on_delayed_switch_control, .obj = control,
            .time = &zero_delay, .value = &value, .user_data = (PLI_BYTE8 *)entry,
        };
        vpiHandle registration = vpi_register_cb(&change);
        if (!registration) {
            vpi_free_object(primitive);
            release_switch_delays(&entry->delays);
            free(entry);
            return 0;
        }
        vpi_free_object(registration);
    }
    entry->next = bit->delayed_switches;
    bit->delayed_switches = entry;
    if (!observe_switch_delays(&entry->delays)) {
        entry->delay_unavailable = 1;
        return 0;
    }
    value.format = vpiScalarVal;
    vpi_get_value(control, &value);
    return value.format == vpiScalarVal && update_delayed_switch(entry, value.value.scalar);
}

static int register_switch_callbacks(struct WatchedDriverBit *bit, vpiHandle terminal, size_t local,
                                     struct DriverNetwork *network) {
    vpiHandle peer = NULL, primitive = NULL, control = NULL;
    int resistive;
    if (!switch_peer(terminal, network->nets[local], &peer, &primitive, &resistive, NULL, 0, &control))
        return 0;
    bit->switch_network = 1;
    size_t index = 0;
    while (index < network->count && !vpi_compare_objects(network->nets[index], peer)) ++index;
    int valid = 1;
    if (index < network->count) {
        vpi_free_object(peer);
    } else if (network->count < MAX_RECORDED_NETS) {
        network->nets[network->count++] = peer;
    } else {
        vpi_free_object(peer);
        valid = 0;
    }
    if (valid && control && local <= index) {
        const int type = vpi_get(vpiType, control);
        valid = type == vpiConstant || (vpi_get(vpiSize, control) == 1 &&
            (type == vpiReg || type == vpiRegBit || type == vpiNet || type == vpiNetBit));
        if (valid) {
            vpiHandle delay = vpi_handle(vpiDelay, primitive);
            if (delay) {
                valid = register_delayed_switch(bit, terminal, control, type);
                vpi_free_object(delay);
            } else if (type != vpiConstant) {
                valid = register_driver_callback(bit, control, vpiScalarVal, on_driver_change);
            }
            if (valid && type != vpiConstant && index && !(network->witnessed & (1u << index)) &&
                register_driver_callback(bit, network->nets[index], vpiStrengthVal, on_switch_endpoint_change))
                network->witnessed |= 1u << index;
        }
    }
    if (control) vpi_free_object(control);
    vpi_free_object(primitive);
    return valid;
}

static int register_net_driver_changes(struct WatchedDriverBit *bit, size_t local, struct DriverNetwork *network,
                                       size_t *driver_count) {
    vpiHandle net = network->nets[local];
    const int type = vpi_get(vpiType, net);
    if (type != vpiNet && type != vpiNetBit) return 0;
    const int expected = type == vpiNetBit ? vpiContAssignBit : vpiContAssign;
    vpiHandle iterator = vpi_iterate(vpiDriver, net);
    if (!iterator) return 0;
    vpiHandle drivers[MAX_RECORDED_DRIVERS];
    vpiHandle observed_ports[MAX_RECORDED_DRIVERS];
    size_t count = 0;
    size_t observed_count = 0;
    for (vpiHandle driver; (driver = vpi_scan(iterator));) {
        const int driver_type = vpi_get(vpiType, driver);
        if (driver_type == vpiPrimTerm && vpi_get(vpiDirection, driver) == vpiInout) {
            if (register_switch_callbacks(bit, driver, local, network)) continue;
            vpi_free_object(iterator);
            return 0;
        }
        const int primitive_output = driver_type == vpiPrimTerm && vpi_get(vpiDirection, driver) == vpiOutput;
        const int port_output = type == vpiNet && driver_type == vpiPort &&
            vpi_get(vpiDirection, driver) == vpiOutput && vpi_get(vpiSize, driver) == 1;
        if ((driver_type != expected && !primitive_output && !port_output) ||
            count + observed_count == MAX_RECORDED_DRIVERS) {
            vpi_free_object(iterator);
            return 0;
        }
        if (port_output) observed_ports[observed_count++] = driver;
        else drivers[count++] = driver;
    }
    if (observed_count) {
        size_t port_count = 0;
        if (!collect_output_ports(net, observed_ports, observed_count, drivers + count,
                                  MAX_RECORDED_DRIVERS - count, &port_count)) return 0;
        count += port_count;
    }
    if (count > MAX_RECORDED_DRIVERS - *driver_count) return 0;
    *driver_count += count;
    for (size_t index = 0; index < count; ++index) {
        const int port = vpi_get(vpiType, drivers[index]) == vpiPort;
        vpiHandle object = port ? vpi_handle(vpiLowConn, drivers[index]) : drivers[index];
        if (!object) return 0;
        // VCS exposes individual child-side changes even when the parent net
        // reports only one of its output-port drivers.
        const int separate = !port || (vpi_get(vpiSize, object) == 1 && !vpi_compare_objects(object, net));
        const int registered = separate &&
            register_driver_callback(bit, object, port ? vpiScalarVal : vpiStrengthVal, on_driver_change);
        if (port) vpi_free_object(object);
        if (!registered) return 0;
    }
    return 1;
}

static void register_bit_driver_changes(struct WatchedDriverBit *bit) {
    struct DriverNetwork network = { .nets = { bit->net }, .count = 1 };
    size_t count = 0;
    int valid = 1;
    for (size_t index = 0; valid && index < network.count; ++index)
        valid = register_net_driver_changes(bit, index, &network, &count);
    for (size_t index = 1; index < network.count; ++index) vpi_free_object(network.nets[index]);
    bit->registered = valid && (count >= 2 || (count == 1 && bit->switch_network));
}

static void register_driver_changes(struct Watch *watch) {
    if (!is_resolved_wire(watch->object, vpi_get(vpiType, watch->object))) return;
    struct PackedRange range = { 0, 0 };
    if (watch->width > 1 && read_packed_range(watch->object, &range) != watch->width) return;
    watch->driver_bits = calloc((size_t)watch->width, sizeof(*watch->driver_bits));
    if (!watch->driver_bits) {
        recording_failed("cannot allocate driver watches for", watch->path);
        return;
    }
    const int step = range.left <= range.right ? 1 : -1;
    for (int offset = 0; offset < watch->width; ++offset) {
        struct WatchedDriverBit *bit = &watch->driver_bits[offset];
        bit->watch = watch;
        bit->net = watch->width == 1 ? watch->object :
            vpi_handle_by_index(watch->object, range.left + step * offset);
        if (bit->net) register_bit_driver_changes(bit);
    }
}

// Offset zero is the leftmost value bit, including ascending declarations.
// A requested driver probe may have failed on just one lane of a net.
static void write_driver_change_mask(FILE *stream, const struct Watch *watch) {
    fputc('"', stream);
    for (int offset = 0; offset < watch->width; ++offset)
        fputc(watch->driver_bits && watch->driver_bits[offset].registered ? '1' : '0', stream);
    fputc('"', stream);
}

static PLI_INT32 on_change(p_cb_data callback) {
    struct Watch *watch = (struct Watch *)callback->user_data;
    if (failed || !ready) return 0;
    const char *bits = packed_value(watch);
    if (!bits) return 0;
    char event_bits[MAX_PACKED_WIDTH + 1];
    const int with_sample = live && pending_advance && watch->sample_on_change;
    // VPI owns the value buffer and can reuse it during driver enumeration.
    const int with_drivers = record_drivers && strchr(bits, 'x');
    if (with_sample || with_drivers) {
        memcpy(event_bits, bits, (size_t)watch->width + 1);
        bits = event_bits;
        if (with_sample && !read_sampled_values()) return 0;
    }
    const uint64_t time = tick();
    complete_pending_external_write(watch, bits);
    const uint64_t event_ordinal = ordinal;
    if (pending_driver_override.watch == watch && pending_driver_override.ordinal == ordinal)
        pending_driver_override.value_changed = 1;
    if (record_drivers && watch->width == 1 && watch->driver_value != bits[0]) {
        watch->driver_value = bits[0];
        watch->driver_value_tick = time;
    }
    if (watch->driver_bits)
        for (int offset = 0; offset < watch->width; ++offset) {
            struct WatchedDriverBit *bit = &watch->driver_bits[offset];
            if (bit->value == bits[offset]) continue;
            bit->value = bits[offset];
            bit->net_change_tick = time;
            if (bit->switch_network) schedule_driver_sample(bit);
        }
    struct WatchEvent event = { 0 };
    FILE *stream = begin_watch_event(&event, watch, "signal-value-changed", time, bits);
    if (!stream) return 0;
    if (with_drivers) write_continuous_drivers(stream, watch, bits);
    if (!finish_watch_event(&event, with_sample)) return 0;
#ifdef WAVE_WORKBENCH_VCS_NBA_TAGS
    watch->prior_change = watch->last_change;
    watch->last_change_tick = time;
    watch->last_change = ordinal;
    memcpy(watch->last_bits, bits, (size_t)watch->width + 1);
#endif
#ifdef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
    if (!failed) observe_modport_change(watch, bits);
#endif
    if (!failed && live && pending_advance && watch->break_on_change &&
        write_snapshot_at(0, SIGNAL_CHANGE, event_ordinal))
        live_command_loop(SIGNAL_CHANGE, event_ordinal);
    return 0;
}

static PLI_INT32 on_override(p_cb_data callback) {
    struct Watch *watch = (struct Watch *)callback->user_data;
    if (failed || !ready) return 0;
    const int forced = callback->reason == cbForce;
    const uint64_t time = tick();
    if (watch->driver_bits) {
        const int known = pending_driver_override.watch == watch &&
            pending_driver_override.reason == callback->reason && pending_driver_override.time == time &&
            pending_driver_override.ordinal + pending_driver_override.value_changed == ordinal;
        // Without a matching selection a force may affect every bit. An
        // ambiguous partial release cannot prove that all bits were freed.
        if (known || forced || watch->width == 1) {
            const int first = known ? pending_driver_override.first : 0;
            const int last = known ? pending_driver_override.last : watch->width - 1;
            for (int offset = first; offset <= last; ++offset) {
                struct WatchedDriverBit *bit = &watch->driver_bits[offset];
                bit->forced = forced;
                schedule_driver_sample(bit);
            }
        }
        pending_driver_override.watch = NULL;
    }
    const char *bits = packed_value(watch);
    if (!bits) return 0;
    struct WatchEvent event = { 0 };
    const char *kind = forced ? "signal-forced" : "signal-released";
    if (begin_watch_event(&event, watch, kind, time, bits)) finish_watch_event(&event, 0);
    return 0;
}

static int register_watch_overrides(struct Watch *watch) {
    s_cb_data callback = {
        .reason = cbForce, .cb_rtn = on_override, .obj = watch->object,
        .time = &watch->time, .value = &watch->value, .user_data = (PLI_BYTE8 *)watch,
    };
    const vpiHandle force = vpi_register_cb(&callback);
    callback.reason = cbRelease;
    if (!force || !vpi_register_cb(&callback)) {
        recording_failed("force or release callback unavailable for", watch->path);
        return 0;
    }
    return 1;
}

static int register_watch_changes(struct Watch *watch) {
    if (watch->reports_changes) return 1;
    watch->time.type = vpiSimTime;
    watch->value.format = vpiBinStrVal;
    s_cb_data callback = {
        .reason = cbValueChange, .cb_rtn = on_change, .obj = watch->object,
        .time = &watch->time, .value = &watch->value,
        .user_data = (PLI_BYTE8 *)watch,
    };
    watch->reports_changes = vpi_register_cb(&callback) != NULL;
    // During startup, register these callbacks after all watches are known.
    // Signals added from the debugger opt in when change tracking starts.
    if (ready && watch->reports_changes) {
        if (record_overrides && !register_watch_overrides(watch)) return 0;
        if (record_driver_changes) register_driver_changes(watch);
    }
    return watch->reports_changes;
}

static void write_json_string(FILE *stream, const char *value) {
    fputc('"', stream);
    for (const unsigned char *byte = (const unsigned char *)value; *byte; ++byte) {
        if (*byte == '"' || *byte == '\\')
            fprintf(stream, "\\%c", *byte);
        else if (*byte < 32)
            fprintf(stream, "\\u%04x", (unsigned)*byte);
        else
            fputc(*byte, stream);
    }
    fputc('"', stream);
}

struct InterfaceAccess {
    const char *instance;
    const char *signal;
    int write;
};

struct InterfaceAccesses {
    struct InterfaceAccess entries[MAX_INTERFACE_ACCESSES];
    size_t count;
    size_t used;
    unsigned remaining;
    int incomplete;
    char paths[16384];
};

struct InterfaceBinding {
    char handle[4097];
    char instance[4097];
};

static int valid_path(const char *path);

struct StatementIndex {
    char bits[65];
    int is_signed;
};

struct StatementSelection {
    struct StatementIndex index;
    struct StatementIndex prefix[MAX_PACKED_DIMENSIONS - 1];
    size_t prefix_count;
    int span_width;
    int projected_width;
    int width;
    int direction;
    int fixed_range;
    int literal_part_operands;
    int left;
    int right;
};

static int is_statement_storage(int type) {
    return type == vpiNet || type == vpiReg || type == vpiIntegerVar || type == vpiBitVar;
}

static int is_statement_bit_select(int type) {
    return type == vpiBitSelect || type == vpiRegBit || type == vpiNetBit;
}

static const char *read_statement_bits(vpiHandle object, int maximum_width) {
    const int width = vpi_get(vpiSize, object);
    if (width <= 0 || width > maximum_width) return NULL;
    s_vpi_value value = { .format = vpiBinStrVal };
    vpi_get_value(object, &value);
    const char *bits = value.value.str;
    return bits && strlen(bits) == (size_t)width &&
        strspn(bits, "01xzXZ") == (size_t)width ? bits : NULL;
}

static vpiHandle statement_index_handle(vpiHandle lhs) {
    vpiHandle index = vpi_handle(vpiIndex, lhs);
    if (!index) {
        // VCS exposes the index of a projected packed reg through an iterator.
        vpiHandle indices = vpi_iterate(vpiIndex, lhs);
        if (indices) {
            index = vpi_scan(indices);
            if (index) vpi_free_object(indices);
        }
    }
    return index;
}

static int statement_scalar_readable(vpiHandle object) {
    if (!object) return 0;
    const int type = vpi_get(vpiType, object);
    if (is_statement_storage(type)) return !statement_index_handle(object);
    return type == vpiConstant && vpi_get(vpiConstType, object) != vpiStringConst &&
        vpi_get(vpiConstType, object) != vpiRealConst;
}

static const char *statement_bits(vpiHandle object, int maximum_width) {
    return statement_scalar_readable(object) ? read_statement_bits(object, maximum_width) : NULL;
}

static int statement_index_expression(vpiHandle object, unsigned depth, unsigned *remaining, int *sign) {
    if (!object || !depth || !*remaining) return 0;
    --*remaining;
    if (vpi_get(vpiType, object) != vpiOperation) {
        if (!statement_scalar_readable(object)) return 0;
        *sign = vpi_get(vpiSigned, object);
        return *sign == 0 || *sign == 1;
    }
    int arity;
    switch (vpi_get(vpiOpType, object)) {
    case vpiMinusOp:
    case vpiPlusOp:
    case vpiBitNegOp:
        arity = 1;
        break;
    case vpiAddOp:
    case vpiSubOp:
    case vpiMultOp:
    case vpiBitAndOp:
    case vpiBitOrOp:
    case vpiBitXorOp:
    case vpiBitXNorOp:
        arity = 2;
        break;
    default:
        return 0;
    }
    // Check the entire expression before reading it. A function, update, or
    // unsupported operand anywhere in the tree makes the sample unavailable.
    vpiHandle operands = vpi_iterate(vpiOperand, object);
    if (!operands) return 0;
    int signed_operands = 1;
    for (int index = 0; index < arity; ++index) {
        vpiHandle operand = vpi_scan(operands);
        if (!operand) return 0;
        int operand_sign;
        if (!statement_index_expression(operand, depth - 1, remaining, &operand_sign)) {
            vpi_free_object(operands);
            return 0;
        }
        signed_operands &= operand_sign;
    }
    if (vpi_scan(operands)) {
        vpi_free_object(operands);
        return 0;
    }
    // VCS can omit vpiSigned on an operation. For these operators the
    // expression is signed only when every operand is signed.
    const int reported = vpi_get(vpiSigned, object);
    *sign = reported == 0 || reported == 1 ? reported : signed_operands;
    return 1;
}

static const char *statement_rhs_bits(vpiHandle object) {
    if (!object) return NULL;
    const int type = vpi_get(vpiType, object);
    if ((is_statement_bit_select(type) || type == vpiPartSelect) &&
        vpi_get(vpiConstantSelect, object) == 1) {
        const vpiHandle parent = vpi_handle(vpiParent, object);
        if (!parent || !is_statement_storage(vpi_get(vpiType, parent)) ||
            statement_index_handle(parent)) return NULL;
        return read_statement_bits(object, MAX_PACKED_WIDTH);
    }
    return statement_bits(object, MAX_PACKED_WIDTH);
}

static int statement_constant(vpiHandle object, int *result) {
    if (!object || vpi_get(vpiType, object) != vpiConstant ||
        vpi_get(vpiSize, object) > 32) return 0;
    const char *bits = statement_bits(object, 32);
    if (!bits || bits[strspn(bits, "01")]) return 0;
    const int64_t magnitude = (int64_t)strtoull(bits, NULL, 2);
    const int64_t value = *bits == '1' && vpi_get(vpiSigned, object) == 1
        ? magnitude - (INT64_C(1) << strlen(bits)) : magnitude;
    if (value < INT32_MIN || value > INT32_MAX) return 0;
    *result = (int)value;
    return 1;
}

static int sample_statement_index(vpiHandle object, struct StatementIndex *index) {
    unsigned budget = 32;
    if (!statement_index_expression(object, 8, &budget, &index->is_signed)) return 0;
    const char *bits = read_statement_bits(object, 64);
    if (!bits) return 0;
    strcpy(index->bits, bits);
    return 1;
}

static int sample_statement_prefix(vpiHandle lhs, size_t count, struct StatementIndex *prefix) {
    while (count) {
        lhs = vpi_handle(vpiParent, lhs);
        if (!lhs || !sample_statement_index(statement_index_handle(lhs), &prefix[--count])) return 0;
    }
    return 1;
}

static void sample_statement_selection(vpiHandle lhs, size_t depth, struct StatementSelection *selection) {
    if (!lhs || !depth ||
        !sample_statement_prefix(lhs, depth - 1, selection->prefix)) return;
    selection->prefix_count = depth - 1;
    const int type = vpi_get(vpiType, lhs);
    vpiHandle index = NULL;
    vpiHandle width = NULL;
    if (is_statement_bit_select(type) || type == vpiReg || type == vpiNet || type == vpiVarSelect) {
        index = statement_index_handle(lhs);
        if (statement_constant(index, &selection->left)) {
            selection->right = selection->left;
            selection->fixed_range = 1;
            return;
        }
        selection->width = 1;
        if (!is_statement_bit_select(type)) {
            const int size = vpi_get(vpiSize, lhs);
            if (size > 1 && size <= MAX_PACKED_WIDTH) selection->projected_width = size;
        }
    } else if (type == vpiIndexedPartSelect) {
        index = vpi_handle(vpiBaseExpr, lhs);
        width = vpi_handle(vpiWidthExpr, lhs);
        const int direction = vpi_get(vpiIndexedPartSelectType, lhs);
        selection->direction = direction == vpiPosIndexed ? 1 : direction == vpiNegIndexed ? -1 : 0;
    } else if (type == vpiPartSelect) {
        vpiHandle left = vpi_handle(vpiLeftRange, lhs);
        vpiHandle right = vpi_handle(vpiRightRange, lhs);
        const int literal_bounds = statement_constant(left, &selection->left) &&
            statement_constant(right, &selection->right);
        const int64_t span = literal_bounds ? llabs((int64_t)selection->left - selection->right) + 1 : 0;
        const int size = vpi_get(vpiSize, lhs);
        if (size > 0 && size <= MAX_PACKED_WIDTH) selection->span_width = size;
        if (vpi_get(vpiConstantSelect, lhs) == 1 ||
            (depth > 1 && span > 0 && span == size)) {
            selection->fixed_range = span > 0 && span <= MAX_PACKED_WIDTH;
            return;
        }
        if (depth > 1 && size == 0 && literal_bounds) {
            // This handle can report either endpoints or base and width.
            selection->literal_part_operands = 1;
            return;
        }
        // VCS T-2022.06 exposes indexed selections as base and width on this handle.
        // Resolve direction against the source assignment during replay.
        index = left;
        width = right;
    }
    if (width && !statement_constant(width, &selection->width)) return;
    if (selection->width <= 0 || selection->width > MAX_PACKED_WIDTH) return;
    if (!sample_statement_index(index, &selection->index)) *selection->index.bits = '\0';
}

static int read_override_coordinate(const char **cursor, int32_t *coordinate) {
    const char *start = *cursor;
    const char *digits = *start == '-' ? start + 1 : start;
    if (*digits < '0' || *digits > '9') return 0;
    char *end;
    errno = 0;
    const long value = strtol(start, &end, 10);
    if (errno || value < INT32_MIN || value > INT32_MAX) return 0;
    *coordinate = (int32_t)value;
    *cursor = end;
    return 1;
}

static void encode_override_coordinate(struct StatementIndex *index, int32_t coordinate) {
    const uint32_t bits = (uint32_t)coordinate;
    for (size_t bit = 0; bit < 32; ++bit)
        index->bits[bit] = '0' + ((bits >> (31 - bit)) & 1);
    index->bits[32] = '\0';
    index->is_signed = 1;
}

static const char *skip_override_space(const char *cursor) {
    while (isspace((unsigned char)*cursor)) ++cursor;
    return cursor;
}

static int read_indexed_override(const char *cursor, int type, struct IndexedOverride *result) {
    struct IndexedOverride parsed = { 0 };
    while (*cursor == '[') {
        cursor = skip_override_space(cursor + 1);
        int32_t index;
        if (!read_override_coordinate(&cursor, &index)) return 0;
        cursor = skip_override_space(cursor);
        if (*cursor == ']') {
            if (parsed.prefix_count == MAX_PACKED_DIMENSIONS - 1) return 0;
            parsed.prefix[parsed.prefix_count++] = index;
            cursor = skip_override_space(cursor + 1);
            continue;
        }
        if ((*cursor != '+' && *cursor != '-') || cursor[1] != ':') return 0;
        parsed.base = index;
        parsed.direction = *cursor == '+' ? 1 : -1;
        cursor = skip_override_space(cursor + 2);
        int32_t width;
        if (!read_override_coordinate(&cursor, &width) || width <= 0 || width > MAX_PACKED_WIDTH) return 0;
        cursor = skip_override_space(cursor);
        if (*cursor != ']') return 0;
        cursor = skip_override_space(cursor + 1);
        if (type == vpiRelease) {
            if (*cursor != ';' || *skip_override_space(cursor + 1)) return 0;
        } else if (*cursor != '=') {
            return 0;
        }
        parsed.width = (int)width;
        *result = parsed;
        return 1;
    }
    return 0;
}

static void find_decompiled_override(vpiHandle object, struct Statement *statement) {
    // VCS can expose a constant indexed target in the decompiled statement
    // even when vpiLhs is unavailable.
    const char *text = vpi_get_str(vpiDecompile, object);
    const char *keyword = statement->override_type == vpiForce ? "force" : "release";
    const size_t length = strlen(keyword);
    if (!text || strncmp(text, keyword, length) || !isspace((unsigned char)text[length])) return;
    const char *lhs = skip_override_space(text + length);
    const size_t scope_length = strlen(statement->scope);
    for (size_t index = 0; index < watch_count; ++index) {
        const struct Watch *watch = &watches[index];
        const size_t name_length = strlen(watch->signal);
        if (scope_length != (size_t)(watch->signal - watch->path - 1) ||
            strncmp(watch->path, statement->scope, scope_length) ||
            strncmp(lhs, watch->signal, name_length)) continue;
        if (read_indexed_override(skip_override_space(lhs + name_length), statement->override_type,
                                  &statement->indexed_override)) {
            statement->watch = watch;
            return;
        }
    }
}

static void sample_flattened_override_prefix(vpiHandle lhs, const struct Watch *watch,
                                             struct StatementSelection *selection) {
    if (!selection->fixed_range) return;
    const int type = vpi_get(vpiType, lhs);
    if (type != vpiPartSelect && !is_statement_bit_select(type)) return;
    // VCS can skip the outer packed selections in vpiParent while retaining their
    // exact constant indices in the select object's hierarchical name.
    const char *name = vpi_get_str(vpiFullName, lhs);
    const size_t base_length = strlen(watch->path);
    if (!name || strncmp(name, watch->path, base_length)) return;
    const char *suffix = name + base_length;
    int32_t prefix[MAX_PACKED_DIMENSIONS - 1];
    size_t count = 0;
    while (*suffix == '[') {
        ++suffix;
        int32_t left;
        if (!read_override_coordinate(&suffix, &left)) return;
        int32_t right = left;
        if (*suffix == ':') {
            ++suffix;
            if (!read_override_coordinate(&suffix, &right)) return;
        }
        if (*suffix != ']') return;
        ++suffix;
        if (*suffix == '\0') {
            if (!count || left != selection->left || right != selection->right) return;
            break;
        }
        if (left != right || count == MAX_PACKED_DIMENSIONS - 1) return;
        prefix[count++] = left;
    }
    if (*suffix || !count) return;
    for (size_t axis = 0; axis < count; ++axis)
        encode_override_coordinate(&selection->prefix[axis], prefix[axis]);
    selection->prefix_count = count;
}

static void add_interface_access(struct InterfaceAccesses *accesses, vpiHandle object, int write) {
    const char *path = vpi_get_str(vpiFullName, object);
    const char *separator = path ? strrchr(path, '.') : NULL;
    if (!separator || separator == path || !separator[1] || strlen(path) > 4096) {
        accesses->incomplete = 1;
        return;
    }
    const size_t prefix = (size_t)(separator - path);
    for (size_t i = 0; i < accesses->count; ++i) {
        const struct InterfaceAccess *entry = &accesses->entries[i];
        if (entry->write == write && strlen(entry->instance) == prefix &&
            !strncmp(entry->instance, path, prefix) && !strcmp(entry->signal, separator + 1))
            return;
    }
    // VPI may reuse its string buffer on the next call, including when
    // resolving another member of the very same statement.
    const size_t bytes = strlen(path) + 1;
    if (accesses->count == MAX_INTERFACE_ACCESSES || bytes > sizeof accesses->paths - accesses->used) {
        accesses->incomplete = 1;
        return;
    }
    char *copy = accesses->paths + accesses->used;
    memcpy(copy, path, bytes);
    copy[prefix] = '\0';
    accesses->used += bytes;
    accesses->entries[accesses->count++] = (struct InterfaceAccess){ copy, copy + prefix + 1, write };
}

static void collect_interface_accesses(vpiHandle operand, int write, unsigned depth,
                                       struct InterfaceAccesses *accesses) {
    if (!operand) return;
    if (!depth || !accesses->remaining) {
        accesses->incomplete = 1;
        return;
    }
    --accesses->remaining;
    const int type = vpi_get(vpiType, operand);
    if (type == vpiIODecl || type == vpiPort) {
        vpiHandle parent = vpi_handle(vpiParent, operand);
        if (!parent || vpi_get(vpiType, parent) != vpiModport) return;
        vpiHandle expr = vpi_handle(vpiExpr, operand);
        if (!expr) accesses->incomplete = 1;
        else collect_interface_accesses(expr, write, depth - 1, accesses);
    } else if (is_statement_storage(type)) {
        vpiHandle scope = vpi_handle(vpiScope, operand);
        if (scope && vpi_get(vpiType, scope) == vpiInterface)
            add_interface_access(accesses, operand, write);
    } else if (is_statement_bit_select(type) || type == vpiPartSelect || type == vpiIndexedPartSelect) {
        // A selected modport member can resolve directly to its physical variable.
        collect_interface_accesses(vpi_handle(vpiParent, operand), write, depth - 1, accesses);
        if (is_statement_bit_select(type) && vpi_get(vpiConstantSelect, operand) != 1)
            collect_interface_accesses(statement_index_handle(operand), 0, depth - 1, accesses);
    } else if (type == vpiOperation) {
        const int op = vpi_get(vpiOpType, operand);
        const int conditional = op == vpiConditionOp;
        const int short_circuit = op == vpiLogAndOp || op == vpiLogOrOp || op == vpiImplyOp;
        vpiHandle operands = vpi_iterate(vpiOperand, operand);
        if (!operands) return;
        int truth = 0;
        vpiHandle child;
        for (unsigned i = 0; (child = vpi_scan(operands)); ++i) {
            if (!accesses->remaining) {
                accesses->incomplete = 1;
                vpi_free_object(operands);
                break;
            }
            if (conditional && i && i != (truth ? 1u : 2u)) continue;
            collect_interface_accesses(child, write, depth - 1, accesses);
            if (i || !(conditional || short_circuit)) continue;
            // Only sample simple side-effect-free conditions. Never run a
            // user's function a second time to decide which branch executed.
            const char *bits = statement_rhs_bits(child);
            truth = bits && strchr(bits, '1');
            if (!truth && (!bits || bits[strspn(bits, "0")])) {
                accesses->incomplete = 1;
                vpi_free_object(operands);
                break;
            }
            if (short_circuit && truth == (op == vpiLogOrOp)) {
                vpi_free_object(operands);
                break;
            }
        }
    }
}

static int copy_trimmed_path(const char *start, const char *end, char *output) {
    while (start < end && isspace((unsigned char)*start)) ++start;
    while (end > start && isspace((unsigned char)end[-1])) --end;
    const size_t length = (size_t)(end - start);
    if (!length || length > 4096) return 0;
    memcpy(output, start, length);
    output[length] = '\0';
    return valid_path(output);
}

static void resolve_interface_binding(vpiHandle statement, struct InterfaceBinding *binding) {
    const char *text = statement ? vpi_get_str(vpiDecompile, statement) : NULL;
    if (!text) return;
    const char *equals = strchr(text, '=');
    if (!equals || equals == text || equals[1] == '=') return;
    const char *semicolon = strchr(equals + 1, ';');
    if (!semicolon) return;
    const char *tail = semicolon + 1;
    while (isspace((unsigned char)*tail)) ++tail;
    if (*tail) return;
    if (!copy_trimmed_path(text, equals, binding->handle) ||
        !copy_trimmed_path(equals + 1, semicolon, binding->instance)) {
        binding->handle[0] = '\0';
        binding->instance[0] = '\0';
        return;
    }
    // A scalar assignment such as stimulus = 9 or result = read_port.data
    // can also have a path-shaped RHS. Resolve the RHS and require VCS to
    // identify it as an interface object before recording a rebinding.
    vpiHandle target = vpi_handle_by_name((PLI_BYTE8 *)binding->instance, NULL);
    if (!target || vpi_get(vpiType, target) != vpiInterface) {
        binding->handle[0] = '\0';
        binding->instance[0] = '\0';
    }
}

static int write_statement(FILE *stream, const struct Statement *statement,
                           uint64_t time, int framed,
                           const struct InterfaceAccesses *accesses,
                           const struct InterfaceBinding *binding,
                           int lhs_unavailable,
                           const char *rhs_sample,
                           const char *target_sample,
                           const struct StatementSelection *selection) {
    fprintf(stream, "%s{\"tick\":\"%" PRIu64 "\",\"ordinal\":%" PRIu64
            ",\"kind\":\"%s\",\"instance\":\"%s\","
            "\"statementId\":\"vcs-%zu\",\"writeKind\":\"%s\",\"statementSite\":{\"file\":",
            framed ? "wave-workbench {\"execution\":" : "",
            time, ordinal, statement->override_type == vpiForce ? "force-entered" :
                statement->override_type == vpiRelease ? "release-entered" : "assignment-entered",
            statement->scope, statement->id,
            statement->blocking ? "blocking" : "nonblocking");
    write_json_string(stream, statement->file);
    fprintf(stream, ",\"line\":%d", statement->line);
    if (lhs_unavailable && statement->ambiguous_site) fputs(",\"ambiguous\":true", stream);
    fputc('}', stream);
    if (statement->watch) fprintf(stream, ",\"signal\":\"%s\"", statement->watch->signal);
    if (lhs_unavailable) fputs(",\"lhsUnavailable\":true", stream);
    if (rhs_sample) fprintf(stream, ",\"rhsSample\":\"%s\"", rhs_sample);
    if (target_sample) fprintf(stream, ",\"targetValueAtEntry\":\"%s\"", target_sample);
    if (statement->whole_width)
        fprintf(stream, ",\"statementSelection\":{\"wholeWidth\":%d}", statement->whole_width);
    else if (selection->fixed_range || selection->literal_part_operands ||
             *selection->index.bits || selection->span_width) {
        fputs(",\"statementSelection\":{", stream);
        if (selection->fixed_range)
            fprintf(stream, "\"range\":[%d,%d]", selection->left, selection->right);
        else if (selection->literal_part_operands)
            fprintf(stream, "\"partOperands\":[%d,%d]", selection->left, selection->right);
        else if (*selection->index.bits) {
            fprintf(stream, "\"indexBits\":\"%s\",\"signed\":%s,\"width\":%d",
                    selection->index.bits, selection->index.is_signed ? "true" : "false", selection->width);
            if (selection->direction)
                fprintf(stream, ",\"direction\":\"%s\"", selection->direction > 0 ? "+:" : "-:");
            if (selection->projected_width)
                fprintf(stream, ",\"projectedWidth\":%d", selection->projected_width);
        } else
            fprintf(stream, "\"spanWidth\":%d", selection->span_width);
        if (selection->prefix_count) {
            fputs(",\"packedPrefix\":[", stream);
            for (size_t i = 0; i < selection->prefix_count; ++i) {
                const struct StatementIndex *index = &selection->prefix[i];
                fprintf(stream, "%s{\"indexBits\":\"%s\",\"signed\":%s}",
                        i ? "," : "", index->bits, index->is_signed ? "true" : "false");
            }
            fputc(']', stream);
        }
        fputc('}', stream);
    }
    if (accesses->incomplete) fputs(",\"interfaceAccessesIncomplete\":true", stream);
    if (accesses->count) {
        const char *delimiter = ",\"interfaceAccesses\":[";
        for (size_t index = 0; index < accesses->count; ++index) {
            const struct InterfaceAccess *access = &accesses->entries[index];
            fprintf(stream, "%s{\"direction\":\"%s\",\"instance\":", delimiter, access->write ? "write" : "read");
            write_json_string(stream, access->instance);
            fputs(",\"signal\":", stream);
            write_json_string(stream, access->signal);
            fputc('}', stream);
            delimiter = ",";
        }
        fputc(']', stream);
    }
    if (*binding->handle) {
        fputs(",\"interfaceBindings\":[{\"handle\":", stream);
        write_json_string(stream, binding->handle);
        fputs(",\"instance\":", stream);
        write_json_string(stream, binding->instance);
        fputs("}]", stream);
    }
    fprintf(stream, "}%s\n", framed ? "}" : "");
    return !ferror(stream);
}

static void remember_driver_override(const struct Statement *statement, const struct StatementSelection *selection,
                                     uint64_t time) {
    const struct Watch *watch = statement->watch;
    pending_driver_override.watch = NULL;
    if (!watch || !watch->driver_bits || selection->prefix_count) return;
    int first = 0, last = watch->width - 1;
    if (statement->whole_width != watch->width) {
        struct PackedRange range;
        if (read_packed_range(watch->object, &range) != watch->width) return;
        int64_t left = selection->left, right = selection->right;
        if (statement->indexed_override.width) {
            const struct IndexedOverride *part = &statement->indexed_override;
            left = part->base;
            right = left + part->direction * (part->width - 1);
        } else if (!selection->fixed_range) {
            return;
        }
        const int step = range.left <= range.right ? 1 : -1;
        const int64_t a = (left - range.left) * step, b = (right - range.left) * step;
        if (a < 0 || b < 0 || a >= watch->width || b >= watch->width) return;
        first = (int)(a < b ? a : b);
        last = (int)(a < b ? b : a);
    }
    pending_driver_override.watch = watch;
    pending_driver_override.reason = statement->override_type == vpiForce ? cbForce : cbRelease;
    pending_driver_override.first = first;
    pending_driver_override.last = last;
    pending_driver_override.time = time;
    pending_driver_override.ordinal = ordinal + 1;
    pending_driver_override.value_changed = 0;
}

static PLI_INT32 on_statement(p_cb_data callback) {
    if (failed || !ready) return 0;
    const struct Statement *statement = (const struct Statement *)callback->user_data;
    const uint64_t time = tick();
    struct InterfaceAccesses accesses = { .remaining = 256 };
    struct InterfaceBinding binding = { { 0 }, { 0 } };
    vpiHandle rhs = vpi_handle(vpiRhs, callback->obj);
    vpiHandle lhs = vpi_handle(vpiLhs, callback->obj);
    if (!statement->override_type) {
        collect_interface_accesses(rhs, 0, 16, &accesses);
        collect_interface_accesses(lhs, 1, 16, &accesses);
        resolve_interface_binding(callback->obj, &binding);
    }
    struct StatementSelection selection = { 0 };
    const struct IndexedOverride *override = &statement->indexed_override;
    if (override->width) {
        encode_override_coordinate(&selection.index, override->base);
        selection.width = override->width;
        selection.direction = override->direction;
        selection.prefix_count = override->prefix_count;
        for (size_t axis = 0; axis < override->prefix_count; ++axis)
            encode_override_coordinate(&selection.prefix[axis], override->prefix[axis]);
    } else if (statement->watch) {
        sample_statement_selection(lhs, statement->selection_depth, &selection);
        if (statement->override_type && statement->selection_depth == 1)
            sample_flattened_override_prefix(lhs, statement->watch, &selection);
    }
    char target_sample[MAX_PACKED_WIDTH + 1] = { 0 };
    if (statement->watch && !statement->watch->unpacked_count) {
        const char *value = statement_bits(statement->watch->object, MAX_PACKED_WIDTH);
        if (value) strcpy(target_sample, value);
    }
    const char *target = *target_sample ? target_sample : NULL;
    const int lhs_unavailable = !lhs && statement->lhs_unavailable && !override->width;
    const char *sample = statement->watch || (lhs_unavailable && !statement->ambiguous_site)
        ? statement_rhs_bits(rhs) : NULL;
    if (statement->override_type && record_driver_changes)
        remember_driver_override(statement, &selection, time);
    if ((recording && !write_statement(recording, statement, time, 0, &accesses, &binding, lhs_unavailable, sample, target, &selection)) ||
        (live && !write_statement(stdout, statement, time, 1, &accesses, &binding, lhs_unavailable, sample, target, &selection)))
        recording_failed("cannot write assignment entry for", statement->scope);
    else
        ++ordinal;
    return 0;
}

static void write_ranges(const struct PackedRange *ranges, size_t count) {
    if (count == 1) {
        fprintf(stdout, "\"range\":[%d,%d]", ranges[0].left, ranges[0].right);
        return;
    }
    fputs("\"dimensions\":[", stdout);
    for (size_t axis = 0; axis < count; ++axis)
        fprintf(stdout, "%s[%d,%d]", axis ? "," : "", ranges[axis].left, ranges[axis].right);
    fputc(']', stdout);
}

static int write_snapshot_at(int done, enum LivePhase phase, uint64_t event_ordinal) {
    static const char *units[] = { "s", "ms", "us", "ns", "ps", "fs" };
    static const int magnitudes[] = { 1, 10, 100 };
    const int unit = (2 - time_precision) / 3;
    // Buffer the frame until all reads pass so a VPI error cannot split it.
    if (!read_sampled_values()) return 0;
    fprintf(stdout, "wave-workbench {\"snapshot\":{\"schemaVersion\":1,\"tick\":\"%" PRIu64
            "\",\"scale\":\"%d%s\",\"done\":%s,\"executionEvents\":%s,"
            "\"overrideEvents\":%s,\"driverSamples\":%s,\"driverChangeSamples\":%s,"
            "\"valueChangeEvents\":true,\"signalChangeBreakpoints\":true,\"signalConditionSamples\":true,\"dynamicValueChangeEvents\":true,\"dynamicSignalChangeBreakpoints\":true,\"timeBreakpoints\":true,\"timeSlotEntryBreakpoints\":true,\"dynamicSampling\":true,\"sampleCatalogue\":true,\"statementEntryEvents\":%s,\"nbaCommitEvents\":%s,"
            "\"modportCommitEvents\":%s,\"blockingCommitEvents\":%s,\"values\":",
            tick(), magnitudes[time_precision + 3 * unit], units[unit],
            done ? "true" : "false", dpi_execution ? "true" : "false",
            record_overrides ? "true" : "false", record_drivers ? "true" : "false",
            record_driver_changes ? "true" : "false",
            statement_count ? "true" : "false", nba_execution ? "true" : "false",
#ifdef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
            "true",
#else
            "false",
#endif
#ifdef WAVE_WORKBENCH_VCS_BLOCKING_PARTS
            dpi_execution ? "true" : "false");
#else
            "false");
#endif
    write_sampled_values(stdout);
    fprintf(stdout, ",\"watchLimit\":%d", MAX_WATCHES);
    if (record_driver_changes) {
        int first = 1;
        for (size_t index = 0; index < watch_count; ++index) {
            struct Watch *watch = &watches[index];
            if (watch->driver_mask_reported || !watch->reports_changes) continue;
            fputs(first ? ",\"driverChangeMasks\":{" : ",", stdout);
            write_json_string(stdout, watch->path);
            fputc(':', stdout);
            write_driver_change_mask(stdout, watch);
            watch->driver_mask_reported = 1;
            first = 0;
        }
        if (!first) fputc('}', stdout);
    }
    if (reported_watch_count < watch_count) {
        int first = 1;
        fputs(",\"sampleShapes\":{", stdout);
        for (size_t index = reported_watch_count; index < watch_count; ++index) {
            const struct Watch *watch = &watches[index];
            if (!watch->has_shape) continue;
            fprintf(stdout, "%s\"%s\":{\"signed\":%s", first ? "" : ",",
                    watch->path, watch->is_signed ? "true" : "false");
            if (watch->dimension_count) {
                fputc(',', stdout);
                write_ranges(watch->dimensions, watch->dimension_count);
            }
            if (watch->unpacked_count) {
                fputs(",\"unpacked\":{", stdout);
                write_ranges(watch->unpacked_ranges, watch->unpacked_count);
                fprintf(stdout, ",\"twoState\":%s}", watch->unpacked_two_state ? "true" : "false");
            }
            fputc('}', stdout);
            first = 0;
        }
        fputc('}', stdout);
        reported_watch_count = watch_count;
    }
    fputc('}', stdout);
    if (phase == SLOT_ENTRY) fputs(",\"timeSlotEntry\":true", stdout);
    if (phase == SIGNAL_CHANGE) fprintf(stdout, ",\"signalChangePause\":%" PRIu64, event_ordinal);
    fputs("}\n", stdout);
    return fflush(stdout) == 0 && !ferror(stdout);
}

static int write_snapshot(int done) {
    return write_snapshot_at(done, SLOT_COMPLETE, 0);
}

static PLI_INT32 on_read_only(p_cb_data callback);
static int watch_signal(const char *path, int slot_samples_only);
static int valid_path(const char *path);

static int sample_width(vpiHandle object) {
    const int type = object ? vpi_get(vpiType, object) : 0;
    if (type != vpiNet && type != vpiReg && type != vpiNetBit &&
        type != vpiRegBit && type != vpiBitVar && type != vpiIntegerVar &&
        type != vpiByteVar && type != vpiShortIntVar &&
        type != vpiIntVar && type != vpiLongIntVar && type != vpiEnumVar &&
        type != vpiPackedArrayVar && type != vpiPackedArrayNet &&
        !(type == vpiStructVar && vpi_get(vpiPacked, object) == 1))
        return 0;
    const int width = vpi_get(vpiSize, object);
    return width > 0 && width <= MAX_PACKED_WIDTH ? width : 0;
}

static void sample_catalogue(const char *name) {
    vpiHandle scope = *name && valid_path(name) ? vpi_handle_by_name((PLI_BYTE8 *)name, NULL) : NULL;
    size_t count = 0;
    const int relations[] = { vpiNet, vpiReg, vpiVariables };
    fputs("wave-workbench {\"sampleCandidates\":[", stdout);
    for (size_t relation = 0; scope && relation < sizeof(relations) / sizeof(*relations) && count < 1500; ++relation) {
        vpiHandle iterator = vpi_iterate(relations[relation], scope);
        if (!iterator) continue;
        vpiHandle object;
        while ((object = vpi_scan(iterator))) {
            if (!sample_width(object)) continue;
            const char *path = vpi_get_str(vpiFullName, object);
            if (!path || !*path || !valid_path(path)) continue;
            fprintf(stdout, "%s\"%s\"", count ? "," : "", path);
            if (++count == 1500) {
                vpi_free_object(iterator);
                break;
            }
        }
    }
    puts("]}");
    fflush(stdout);
}

static PLI_INT32 on_next_slot(p_cb_data callback) {
    (void)callback;
    s_cb_data entry = {
        .reason = cbReadOnlySynch, .cb_rtn = on_read_only, .time = &zero_delay,
    };
    if (!vpi_register_cb(&entry))
        recording_failed("read-only time-slot callback unavailable", "");
    return 0;
}

static PLI_INT32 on_breakpoint_time(p_cb_data callback) {
    free((void *)callback->user_data);
    return 0;
}

struct SlotEntry {
    struct SlotEntry *next;
    uint64_t tick;
    s_vpi_time time;
};
static struct SlotEntry *slot_entries;

static PLI_INT32 on_slot_entry(p_cb_data callback) {
    struct SlotEntry *entry = (struct SlotEntry *)callback->user_data;
    struct SlotEntry **cursor = &slot_entries;
    while (*cursor && *cursor != entry) cursor = &(*cursor)->next;
    if (*cursor) *cursor = entry->next;
    const uint64_t target = entry->tick;
    free(entry);
    if (failed || !pending_advance) return 0;
    if (tick() != target) {
        recording_failed("VCS invoked a time breakpoint at the wrong tick", "");
        return 0;
    }
    if (write_snapshot_at(0, SLOT_ENTRY, 0)) live_command_loop(SLOT_ENTRY, 0);
    return 0;
}

static int schedule_breakpoint_time(const char *argument, int slot_entry) {
    char *end = NULL;
    errno = 0;
    const uint64_t target = strtoull(argument, &end, 10);
    const uint64_t current = tick();
    if (errno || !isdigit((unsigned char)*argument) ||
        strcmp(end, "\n") || target <= current)
        return 0;
    if (slot_entry) {
        for (struct SlotEntry *it = slot_entries; it; it = it->next)
            if (it->tick == target) return 1;
        struct SlotEntry *entry = malloc(sizeof(*entry));
        if (!entry) return 0;
        *entry = (struct SlotEntry) {
            .next = slot_entries, .tick = target,
            .time = { .type = vpiSimTime, .high = (uint32_t)(target >> 32), .low = (uint32_t)target },
        };
        s_cb_data start = {
            .reason = cbAtStartOfSimTime, .cb_rtn = on_slot_entry, .time = &entry->time,
            .user_data = (PLI_BYTE8 *)entry,
        };
        if (!vpi_register_cb(&start)) {
            free(entry);
            return 0;
        }
        slot_entries = entry;
        return 1;
    }
    const uint64_t delay = target - current;
    s_vpi_time *time = malloc(sizeof(*time));
    if (!time) return 0;
    *time = (s_vpi_time) {
        .type = vpiSimTime, .high = (uint32_t)(delay >> 32), .low = (uint32_t)delay,
    };
    s_cb_data entry = {
        .reason = cbAfterDelay, .cb_rtn = on_breakpoint_time, .time = time,
        .user_data = (PLI_BYTE8 *)time,
    };
    if (!vpi_register_cb(&entry)) {
        free(time);
        return 0;
    }
    return 1;
}

static PLI_INT32 on_read_only(p_cb_data callback) {
    (void)callback;
    if (failed) return 0;
#ifdef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
    finish_deferred_modport(0);
#endif
    if (pending_advance) {
        pending_advance = 0;
        if (!write_snapshot(0)) return 0;
    }
    live_command_loop(SLOT_COMPLETE, 0);
    return 0;
}

// The last hex digit covers watches 0..3. Validate the complete mask before
// changing any breakpoints, including padding above the last registered bit.
static int set_watch_mask(const char *argument, int change_pause) {
    const size_t length = strspn(argument, "0123456789abcdefABCDEF");
    if (!length || length > (MAX_WATCHES + 3) / 4 || strcmp(argument + length, "\n")) return 0;
    unsigned char selected[MAX_WATCHES] = {0};
    for (size_t digit = 0; digit < length; ++digit) {
        const int ch = tolower((unsigned char)argument[length - digit - 1]);
        const unsigned int value = ch <= '9' ? ch - '0' : ch - 'a' + 10;
        for (size_t bit = 0; bit < 4; ++bit) {
            if (!(value & (1u << bit))) continue;
            const size_t index = 4 * digit + bit;
            if (index >= watch_count) return 0;
            selected[index] = 1;
        }
    }
    for (size_t index = 0; index < watch_count; ++index) {
        if (change_pause) watches[index].break_on_change = selected[index];
        else watches[index].sample_on_change = selected[index];
    }
    return 1;
}

static void live_command_loop(enum LivePhase phase, uint64_t event_ordinal) {
    char command[4110];
    while (fgets(command, sizeof(command), stdin)) {
        if (!strcmp(command, "current\n")) {
            if (!write_snapshot_at(0, phase, event_ordinal)) return;
        } else if (!strncmp(command, "signals ", 8)) {
            const size_t size = strlen(command);
            if (size <= 9 || command[size - 1] != '\n') {
                recording_failed("invalid live sampling catalogue command", "");
                return;
            }
            command[size - 1] = '\0';
            sample_catalogue(command + 8);
        } else if (!strncmp(command, "sample ", 7)) {
            const size_t size = strlen(command);
            if (size <= 8 || command[size - 1] != '\n') {
                recording_failed("invalid live sampling command", "");
                return;
            }
            command[size - 1] = '\0';
            char *path = malloc(size - 7);
            if (path) memcpy(path, command + 7, size - 7);
            const size_t previous_count = watch_count;
            if (!path || !watch_signal(path, 1)) {
                free(path);
                puts("wave-workbench {\"sampleError\":\"VCS cannot sample this packed signal or the watch limit was reached.\"}");
                fflush(stdout);
                continue;
            }
            if (watch_count == previous_count) free(path);
            if (!write_snapshot_at(0, phase, event_ordinal)) return;
        } else if (!strncmp(command, "watch-change ", 13)) {
            const char *argument = command + 13;
            char *end = NULL;
            errno = 0;
            const unsigned long index = strtoul(argument, &end, 10);
            if (errno || !isdigit((unsigned char)*argument) || strcmp(end, "\n") || index >= watch_count ||
                !register_watch_changes(&watches[index])) {
                puts("wave-workbench {\"sampleError\":\"VCS cannot register a live value-change callback for this signal.\"}");
                fflush(stdout);
                continue;
            }
            if (!write_snapshot_at(0, phase, event_ordinal)) return;
        } else if (!strncmp(command, "condition-mask ", 15) || !strncmp(command, "break-mask ", 11)) {
            const int change_pause = command[0] == 'b';
            const char *argument = command + (change_pause ? 11 : 15);
            if (!set_watch_mask(argument, change_pause)) {
                puts("wave-workbench {\"sampleError\":\"Invalid VCS condition sampling mask.\"}");
                fflush(stdout);
                continue;
            }
            if (!write_snapshot_at(0, phase, event_ordinal)) return;
        } else if (!strncmp(command, "schedule ", 9) || !strncmp(command, "schedule-entry ", 15)) {
            const int before = command[8] == '-';
            if (!schedule_breakpoint_time(command + (before ? 15 : 9), before)) {
                puts("wave-workbench {\"sampleError\":\"VCS could not schedule an exact simulation time breakpoint.\"}");
                fflush(stdout);
                continue;
            }
            if (!write_snapshot_at(0, phase, event_ordinal)) return;
        } else if (!strcmp(command, "advance\n")) {
            if (phase != SLOT_COMPLETE) {
                pending_advance = 1;
                return;
            }
            s_cb_data entry = {
                .reason = cbNextSimTime, .cb_rtn = on_next_slot, .time = &zero_delay,
            };
            if (vpi_register_cb(&entry)) pending_advance = 1;
            else recording_failed("next time-slot callback unavailable", "");
            return;
        } else {
            recording_failed("invalid live simulation command", "");
            return;
        }
    }
    vpi_control(vpiFinish, 0);
}

static PLI_INT32 on_end(p_cb_data callback) {
    (void)callback;
#ifdef WAVE_WORKBENCH_VCS_MODPORT_CALLBACKS
    if (!failed) finish_deferred_modport(0);
#endif
#if defined(WAVE_WORKBENCH_VCS_PROBES) && defined(WAVE_WORKBENCH_VCS_PLI_SITES)
    for (size_t index = 0; index < sizeof(probes) / sizeof(*probes); ++index)
        if (pending_blocking[index] && !strcmp(probes[index].kind, "subroutineCall"))
            recording_failed("unfinished PLI write for", probes[index].instance);
#endif
    if (recording) {
        if (!failed && fprintf(recording, "{\"type\":\"end\",\"tick\":\"%" PRIu64
                               "\",\"eventCount\":%" PRIu64 "}\n", tick(), ordinal) < 0)
            recording_failed("cannot write completion record", "");
        if (fclose(recording) != 0) recording_failed("cannot close recording", "");
        recording = NULL;
    }
    if (live && ready && !failed) write_snapshot(1);
    return 0;
}

static int valid_path(const char *path) {
    for (const unsigned char *current = (const unsigned char *)path; *current; ++current)
        if (!isalnum(*current) && !strchr("_$.[-]", *current)) return 0;
    return strlen(path) <= 4096;
}

static int64_t read_packed_range(vpiHandle range, struct PackedRange *bounds) {
    vpiHandle left = vpi_handle(vpiLeftRange, range);
    vpiHandle right = vpi_handle(vpiRightRange, range);
    int64_t width = 0;
    if (left && right) {
        s_vpi_value bound = { .format = vpiIntVal };
        vpi_get_value(left, &bound);
        bounds->left = bound.value.integer;
        vpi_get_value(right, &bound);
        bounds->right = bound.value.integer;
        width = llabs((int64_t)bounds->left - bounds->right) + 1;
    }
    if (left) vpi_free_object(left);
    if (right) vpi_free_object(right);
    return width;
}

static size_t read_declaration_ranges(vpiHandle object, int size, struct PackedRange *bounds) {
    if (size <= 0) return 0;
    vpiHandle iterator = vpi_iterate(vpiRange, object);
    if (!iterator) return read_packed_range(object, &bounds[0]) == size ? 1 : 0;
    size_t count = 0;
    int64_t total = 1;
    vpiHandle range;
    while ((range = vpi_scan(iterator))) {
        const int64_t width = count < MAX_PACKED_DIMENSIONS ? read_packed_range(range, &bounds[count]) : 0;
        vpi_free_object(range);
        if (width == 0 || width > size / total) {
            vpi_free_object(iterator);
            return 0;
        }
        total *= width;
        ++count;
    }
    return total == size ? count : 0;
}

static void read_unpacked_element(struct Watch *watch, int type) {
    const char *suffix = strchr(watch->signal, '[');
    if (!suffix) return;
    vpiHandle parent = vpi_handle(vpiParent, watch->object);
    if (!parent) return;
    if (vpi_get(vpiType, parent) == vpiRegArray &&
        vpi_get(vpiArrayType, parent) == vpiStaticArray) {
        const char *name = vpi_get_str(vpiFullName, parent);
        if (name && strlen(name) == (size_t)(suffix - watch->path) &&
            !strncmp(watch->path, name, (size_t)(suffix - watch->path))) {
            const size_t count = read_declaration_ranges(parent, vpi_get(vpiSize, parent), watch->unpacked_ranges);
            size_t axis = 0;
            for (; axis < count && *suffix == '['; ++axis) {
                char *end;
                errno = 0;
                const long index = strtol(suffix + 1, &end, 10);
                const struct PackedRange bounds = watch->unpacked_ranges[axis];
                if (errno || end == suffix + 1 || *end != ']' ||
                    (index < bounds.left && index < bounds.right) ||
                    (index > bounds.left && index > bounds.right)) break;
                suffix = end + 1;
            }
            if (axis == count && *suffix == '\0') {
                watch->unpacked_count = count;
                watch->unpacked_two_state = type == vpiBitVar;
            }
        }
    }
    vpi_free_object(parent);
}

static void read_watch_shape(struct Watch *watch) {
    const int type = vpi_get(vpiType, watch->object);
    if (type != vpiNet && type != vpiReg && type != vpiBitVar &&
        type != vpiIntegerVar && type != vpiByteVar && type != vpiShortIntVar &&
        type != vpiIntVar && type != vpiLongIntVar &&
        type != vpiPackedArrayVar && type != vpiPackedArrayNet)
        return;
    const int sign = vpi_get(vpiSigned, watch->object);
    if (sign != 0 && sign != 1) return;
    watch->has_shape = 1;
    watch->is_signed = sign;
    read_unpacked_element(watch, type);

    watch->dimension_count = read_declaration_ranges(watch->object, watch->width, watch->dimensions);
}

static int watch_signal(const char *path, int slot_samples_only) {
    const char *separator = strrchr(path, '.');
    if (!separator || separator == path || !separator[1] || !valid_path(path)) {
        if (!slot_samples_only) recording_failed("invalid signal path", path);
        return 0;
    }
    for (size_t index = 0; index < watch_count; ++index)
        if (!strcmp(path, watches[index].path)) return 1;
    if (watch_count == MAX_WATCHES) {
        if (!slot_samples_only) recording_failed("signal selection exceeds the callback budget", path);
        return 0;
    }
    vpiHandle object = vpi_handle_by_name((PLI_BYTE8 *)path, NULL);
    const int width = sample_width(object);
    if (!width) {
        if (!slot_samples_only) recording_failed("packed net or variable unavailable", path);
        return 0;
    }
    if (slot_samples_only) {
        s_vpi_value initial = { .format = vpiBinStrVal };
        vpi_get_value(object, &initial);
        const char *bits = initial.value.str;
        if (!bits || strlen(bits) != (size_t)width ||
            bits[strspn(bits, "01xzXZ")] != '\0') return 0;
    }
    struct Watch *watch = &watches[watch_count];
    watch->path = path;
    watch->signal = separator + 1;
    watch->width = width;
    watch->object = object;
    if (live) read_watch_shape(watch);
    if (!slot_samples_only && !register_watch_changes(watch)) {
        recording_failed("value-change callback unavailable for", path);
        return 0;
    }
    ++watch_count;
    return 1;
}

static int compare_statement_site(const void *left, const void *right) {
    const struct Statement *a = *(struct Statement *const *)left;
    const struct Statement *b = *(struct Statement *const *)right;
    if (a->line != b->line) return a->line < b->line ? -1 : 1;
    if (a->blocking != b->blocking) return a->blocking < b->blocking ? -1 : 1;
    int scope = strcmp(a->scope, b->scope);
    return scope ? scope : strcmp(a->file, b->file);
}

// Callback user_data points into statements, so sort pointers only. A source
// site is ambiguous even if the other statement has an available LHS.
static void mark_ambiguous_statement_sites(void) {
    static struct Statement *order[MAX_STATEMENTS];
    for (size_t index = 0; index < statement_count; ++index)
        order[index] = &statements[index];
    qsort(order, statement_count, sizeof(order[0]), compare_statement_site);
    for (size_t index = 1; index < statement_count; ++index) {
        if (compare_statement_site(&order[index - 1], &order[index])) continue;
        if (order[index - 1]->lhs_unavailable) order[index - 1]->ambiguous_site = 1;
        if (order[index]->lhs_unavailable) order[index]->ambiguous_site = 1;
    }
}

static void watch_assignment(vpiHandle object, const char *scope) {
    if (statement_count == MAX_STATEMENTS) {
        recording_failed("assignment selection exceeds the callback budget, narrow +wave_statement_scope for", scope);
        return;
    }
    int line = vpi_get(vpiLineNo, object);
    const char *file = vpi_get_str(vpiFile, object);
    if (line < 1 || !file || !*file || strlen(file) > 4096) return;
    struct Statement *statement = &statements[statement_count];
    statement->file = malloc(strlen(file) + 1);
    if (!statement->file) {
        recording_failed("cannot allocate assignment source path", scope);
        return;
    }
    strcpy(statement->file, file);
    statement->scope = scope;
    statement->line = line;
    statement->id = statement_count;
    statement->blocking = vpi_get(vpiBlocking, object);
    const int type = vpi_get(vpiType, object);
    statement->override_type = type == vpiForce || type == vpiRelease ? type : 0;
    vpiHandle lhs = vpi_handle(vpiLhs, object);
    statement->lhs_unavailable = lhs == NULL;
    for (size_t depth = 0; lhs && depth <= MAX_PACKED_DIMENSIONS; ++depth) {
        for (size_t index = 0; index < watch_count; ++index) {
            const struct Watch *watch = &watches[index];
            if (strlen(scope) == (size_t)(watch->signal - watch->path - 1) &&
                !strncmp(watch->path, scope, strlen(scope)) &&
                vpi_compare_objects(lhs, watch->object)) {
                statement->watch = watch;
                statement->selection_depth = depth;
                if (!depth && is_statement_storage(vpi_get(vpiType, lhs)))
                    statement->whole_width = watch->width;
                break;
            }
        }
        if (statement->watch) break;
        const int type = vpi_get(vpiType, lhs);
        if (type != vpiPartSelect && type != vpiIndexedPartSelect && type != vpiVarSelect &&
            !is_statement_bit_select(type) &&
            !((type == vpiReg || type == vpiNet) && (depth || statement_index_handle(lhs)))) break;
        lhs = vpi_handle(vpiParent, lhs);
    }
    if (statement->override_type && !statement->watch && statement->lhs_unavailable)
        find_decompiled_override(object, statement);
    if (statement->override_type && !statement->watch) {
        free(statement->file);
        memset(statement, 0, sizeof(*statement));
        return;
    }
    s_cb_data entry = {
        .reason = cbStmt, .cb_rtn = on_statement, .obj = object,
        .time = &zero_delay, .user_data = (PLI_BYTE8 *)statement,
    };
    if (!vpi_register_cb(&entry)) {
        free(statement->file);
        recording_failed("assignment callback unavailable for", scope);
        return;
    }
    ++statement_count;
}

static void visit_statement(vpiHandle statement, void *context, unsigned depth,
                            void (*visit)(vpiHandle, void *)) {
    if (!statement) return;
    if (depth == MAX_STATEMENT_DEPTH) {
        visit(NULL, context);
        return;
    }
    switch (vpi_get(vpiType, statement)) {
    case vpiBegin:
    case vpiNamedBegin:
    case vpiFork:
    case vpiNamedFork: {
        vpiHandle iterator = vpi_iterate(vpiStmt, statement);
        if (!iterator) break;
        vpiHandle child;
        while ((child = vpi_scan(iterator)))
            visit_statement(child, context, depth + 1, visit);
        break;
    }
    case vpiCase: {
        visit(statement, context);
        vpiHandle iterator = vpi_iterate(vpiCaseItem, statement);
        if (!iterator) break;
        vpiHandle item;
        while ((item = vpi_scan(iterator)))
            visit_statement(vpi_handle(vpiStmt, item), context, depth + 1, visit);
        break;
    }
    case vpiIfElse:
        visit_statement(vpi_handle(vpiElseStmt, statement), context, depth + 1, visit);
        /* fall through */
    case vpiIf:
    case vpiDelayControl:
    case vpiEventControl:
    case vpiFor:
    case vpiWhile:
    case vpiRepeat:
    case vpiForever:
    case vpiWait:
        visit(statement, context);
        visit_statement(vpi_handle(vpiStmt, statement), context, depth + 1, visit);
        break;
    default:
        visit(statement, context);
        break;
    }
}

static void visit_assignment(vpiHandle statement, void *context) {
    const char *scope = context;
    if (failed) return;
    if (!statement) {
        recording_failed("statement nesting exceeds the callback budget", scope);
        return;
    }
    const int type = vpi_get(vpiType, statement);
    if (type == vpiAssignment || (record_overrides && (type == vpiForce || type == vpiRelease)))
        watch_assignment(statement, scope);
}

static void watch_statement_scope(const char *scope) {
    if (!*scope || !valid_path(scope)) {
        recording_failed("invalid assignment scope", scope);
        return;
    }
    for (size_t index = 0; index < statement_scope_count; ++index)
        if (!strcmp(scope, statement_scopes[index])) return;
    if (statement_scope_count == MAX_STATEMENT_SCOPES) {
        recording_failed("assignment scope selection exceeds the callback budget", scope);
        return;
    }
    statement_scopes[statement_scope_count++] = scope;
    vpiHandle object = vpi_handle_by_name((PLI_BYTE8 *)scope, NULL);
    if (!object || vpi_get(vpiType, object) != vpiModule) {
        recording_failed("module instance unavailable for assignment capture", scope);
        return;
    }
    const size_t previous = statement_count;
    vpiHandle iterator = vpi_iterate(vpiProcess, object);
    if (iterator) {
        vpiHandle process;
        while ((process = vpi_scan(iterator)))
            visit_statement(vpi_handle(vpiStmt, process), (void *)scope, 0, visit_assignment);
    }
    if (statement_count == previous)
        recording_failed("no supported procedural assignments in", scope);
}

static void write_statement_scopes(FILE *stream) {
    fputs("\"statementScopes\":[", stream);
    for (size_t index = 0; index < statement_scope_count; ++index) {
        if (index) fputc(',', stream);
        write_json_string(stream, statement_scopes[index]);
    }
    fputc(']', stream);
}

static int write_recording_header(void) {
    if (fprintf(recording, "{\"type\":\"vpi-capture\",\"timePrecision\":%d,",
                time_precision) < 0)
        return 0;
#ifdef WAVE_WORKBENCH_VCS_PROBES
    if (dpi_execution && fprintf(recording,
            "\"dpiExecutionEvents\":true,\"probeMapSha256\":\"%s\",",
            WAVE_WORKBENCH_PROBES_SHA256) < 0)
        return 0;
#endif
    if (statement_scope_count && !dpi_execution) {
        write_statement_scopes(recording);
        fputc(',', recording);
    }
    if (fprintf(recording, "\"observationCoverage\":{\"start\":\"%" PRIu64
                "\",\"overrideEvents\":%s,\"signals\":[", tick(), record_overrides ? "true" : "false") < 0)
        return 0;
    for (size_t index = 0; index < watch_count; ++index) {
        const struct Watch *watch = &watches[index];
        if (fprintf(recording, "%s{\"instance\":\"%.*s\",\"signal\":\"%s\",\"width\":%d",
                    index ? "," : "", (int)(watch->signal - watch->path - 1),
                    watch->path, watch->signal, watch->width) < 0)
            return 0;
        // A constant, or a net which stays X/Z, may never fire a callback.
        // Capture the registration value separately so it has no event ordinal.
        const char *initial = packed_value(watch);
        if (!initial || fprintf(recording, ",\"initialValue\":\"%s\"", initial) < 0)
            return 0;
        if (record_drivers) {
            fputs(",\"driverChangeMask\":", recording);
            write_driver_change_mask(recording, watch);
        }
        fputc('}', recording);
    }
    return fputs("]}}\n", recording) != EOF;
}

static int write_scalar_port(FILE *buffer, vpiHandle port, vpiHandle item) {
    const int direction = vpi_get(vpiDirection, port);
    if (direction != vpiInput && direction != vpiOutput) return 0;
    vpiHandle high = vpi_handle(vpiHighConn, port);
    if (!high) return 0;
    const int connected = vpi_compare_objects(high, item);
    vpi_free_object(high);
    if (!connected) return 0;
    vpiHandle low = vpi_handle(vpiLowConn, port);
    if (!low) return 0;
    // The low connection is the declaration to trace. A renamed port can
    // expose a different external name or a compound expression.
    const int type = vpi_get(vpiType, low);
    const char *formal = (type == vpiReg || type == vpiNet) && vpi_get(vpiSize, low) == 1
        ? vpi_get_str(vpiFullName, low) : NULL;
    const int valid = formal && *formal && !strchr(formal, '\\') && strlen(formal) <= 8192;
    if (valid) write_json_string(buffer, formal);
    vpi_free_object(low);
    if (!valid) return 0;
    vpiHandle module = vpi_handle(vpiModule, port);
    if (!module) return 0;
    int line = vpi_get(vpiLineNo, module);
    const char *file = vpi_get_str(vpiFile, module);
    if (line < 1 || !file || !*file || strlen(file) > 8192) line = 0;
    if (line) {
        fputs(direction == vpiInput ? ",\"input\"," : ",\"output\",", buffer);
        write_json_string(buffer, file);
        fprintf(buffer, ",%d]", line);
    }
    vpi_free_object(module);
    return line > 0;
}

// VCS sometimes omits a generated block from KDB even though its variables
// are live. Capture an entire scalar port list or leave it unknown. In
// particular, a connection through an expression is not a direct wire.
static void write_generated_ports(FILE *stream, vpiHandle item) {
    s_vpi_error_info error;
    vpiHandle local = vpi_iterate(vpiPort, item);
    if (local) {
        vpi_free_object(local);
        return;
    }
    if (vpi_chk_error(&error)) return;
    vpiHandle it = vpi_iterate(vpiPortInst, item);
    if (!it) {
        if (!vpi_chk_error(&error)) fputs(",[]", stream);
        return;
    }
    char *text = NULL;
    size_t size = 0;
    FILE *buffer = open_memstream(&text, &size);
    if (!buffer) {
        vpi_free_object(it);
        return;
    }
    unsigned count = 0;
    vpiHandle port;
    while ((port = vpi_scan(it))) {
        if (count >= 64 || vpi_get(vpiType, port) != vpiPort) break;
        fputs(count ? ",[" : ",[[", buffer);
        if (!write_scalar_port(buffer, port, item) || vpi_chk_error(&error)) break;
        ++count;
        if (ftell(buffer) > 65536) break;
    }
    const int complete = !port && count && !vpi_chk_error(&error) && !ferror(buffer);
    if (port) vpi_free_object(it);
    if (fclose(buffer) == 0 && complete) {
        fwrite(text, 1, size, stream);
        fputc(']', stream);
    }
    free(text);
}

// A second pass records the bounds of packed signals and declarations inside
// generate scopes. VCS may return a generated variable at its module iterator.
static int write_instance_variable(FILE *stream, vpiHandle scope, vpiHandle item,
                                   int line, int width, unsigned *remaining) {
    const int type = vpi_get(vpiType, item);
    const int packed_struct = type == vpiStructVar && vpi_get(vpiPacked, item) == 1;
    if (type != vpiReg && type != vpiNet && type != vpiEnumVar && !packed_struct) return 1;
    const char *path = vpi_get_str(vpiFullName, item);
    if (!path || !*path || strlen(path) > 8192) return 1;
    char *name = strdup(path);
    if (!name) return 0;
    const char *owner = vpi_get_str(vpiFullName, scope);
    const size_t size = owner ? strlen(owner) : 0;
    unsigned nested = 0;
    if (size && !strncmp(owner, name, size) && name[size] == '.' && !strchr(name, '\\')) {
        for (const char *cursor = name + size + 1; *cursor; ++cursor)
            if (*cursor == '.') ++nested;
    }
    struct PackedRange bounds;
    // A packed struct has a measured bit width but no declared vector range.
    const int64_t outer = !packed_struct && vpi_get(vpiVector, item) ? read_packed_range(item, &bounds) : 0;
    // For an array of enums the range denotes elements, not individual bits.
    const int packed = outer && (outer == width || (type == vpiEnumVar && width % outer == 0));
    const char *file = vpi_get_str(vpiFile, item);
    if ((nested || packed || packed_struct) && file && *file && strlen(file) <= 8192) {
        fputc('[', stream);
        write_json_string(stream, name);
        fputc(',', stream);
        write_json_string(stream, file);
        fprintf(stream, ",%d,%d,", line, width);
        if (packed) fprintf(stream, "[%d,%d]", bounds.left, bounds.right);
        else fputs("null", stream);
        fprintf(stream, ",%u,\"%s\"", nested,
                packed_struct ? "struct" : type == vpiEnumVar ? "enum" : type == vpiNet ? "net" : "reg");
        if (nested && width == 1 && !packed && (type == vpiReg || type == vpiNet))
            write_generated_ports(stream, item);
        fputs("]\n", stream);
        --*remaining;
    }
    free(name);
    return !ferror(stream);
}

// VCS can elaborate an instance override that the KDB still describes with
// the module default. Read the instance values once, before the first event.
static int write_instance_values(FILE *stream, vpiHandle scope, unsigned depth,
                                 unsigned *remaining, int variables, long limit) {
    if (depth > 128) return 0;
    const int kinds[] = { vpiModule, vpiGenScope, variables ? vpiVariables : vpiParameter, vpiNet };
    const int count = !scope ? 1 : variables ? 4 : 3;
    for (int i = 0; i < count; ++i) {
        vpiHandle it = vpi_iterate(kinds[i], scope);
        if (!it) continue;
        vpiHandle item;
        while ((item = vpi_scan(it))) {
            if (!*remaining || ftell(stream) > limit) {
                vpi_free_object(it);
                return 0;
            }
            if (kinds[i] == vpiModule || kinds[i] == vpiGenScope) {
                if (!write_instance_values(stream, item, depth + 1, remaining, variables, limit)) {
                    vpi_free_object(it);
                    return 0;
                }
                continue;
            }
            const int width = vpi_get(vpiSize, item);
            const int line = vpi_get(vpiLineNo, item);
            if (line <= 0 || width <= 0 || width > MAX_PACKED_WIDTH) continue;
            if (variables) {
                if (!write_instance_variable(stream, scope, item, line, width, remaining)) {
                    vpi_free_object(it);
                    return 0;
                }
                continue;
            }
            const int sign = vpi_get(vpiSigned, item);
            const int type = vpi_get(vpiConstType, item);
            if ((sign != 0 && sign != 1) ||
                (type != vpiDecConst && type != vpiBinaryConst && type != vpiOctConst &&
                 type != vpiHexConst && type != vpiIntConst && type != vpiTimeConst)) continue;
            s_vpi_value value = { .format = vpiBinStrVal };
            vpi_get_value(item, &value);
            const char *raw = value.value.str;
            if (value.format != vpiBinStrVal || !raw || strlen(raw) != (size_t)width ||
                strspn(raw, "01xzXZ") != (size_t)width) continue;
            char bits[MAX_PACKED_WIDTH + 1];
            memcpy(bits, raw, (size_t)width + 1);
            const char *path = vpi_get_str(vpiFullName, item);
            if (!path || !*path || strlen(path) > 8192) continue;
            char *name = strdup(path);
            if (!name) {
                vpi_free_object(it);
                return 0;
            }
            const char *file = vpi_get_str(vpiFile, item);
            if (file && *file && strlen(file) <= 8192) {
                fputc('[', stream);
                write_json_string(stream, name);
                fputc(',', stream);
                write_json_string(stream, file);
                fprintf(stream, ",%d,\"%s\",%s]\n", line, bits, sign ? "true" : "false");
                --*remaining;
            }
            free(name);
        }
    }
    return !ferror(stream);
}

static void record_instance_parameters(void) {
    const char *filename = getenv("WAVE_WORKBENCH_VPI_PARAMETERS");
    if (!filename || !*filename) return;
    FILE *stream = fopen(filename, "wx");
    if (!stream) return;
    unsigned remaining = 16384;
    if (write_instance_values(stream, NULL, 0, &remaining, 0, 2 * 1024 * 1024)) {
        fputs("[]\n", stream);
        remaining = 16384;
        if (write_instance_values(stream, NULL, 0, &remaining, 1, ftell(stream) + 2 * 1024 * 1024))
            fputs("[]\n", stream);
    }
    fclose(stream);
}

static PLI_INT32 on_start(p_cb_data callback) {
    (void)callback;
    record_instance_parameters();
    static const char output_arg[] = "+wave_execution_events=";
    static const char watch_arg[] = "+wave_watch=";
    static const char stop_arg[] = "+wave_break_on_change=";
    static const char scope_arg[] = "+wave_statement_scope=";
    const char *live_mode = getenv("WAVE_WORKBENCH_VPI_LIVE");
    live = live_mode && !strcmp(live_mode, "1");
    s_vpi_vlog_info info;
    if (!vpi_get_vlog_info(&info)) {
        recording_failed("simulator arguments unavailable", "");
        return 0;
    }
    const char *output = NULL;
    for (int index = 0; index < info.argc; ++index) {
        if (!strncmp(info.argv[index], output_arg, sizeof(output_arg) - 1))
            output = info.argv[index] + sizeof(output_arg) - 1;
        if (!strcmp(info.argv[index], "+wave_record_overrides"))
            record_overrides = 1;
        if (!strcmp(info.argv[index], "+wave_record_drivers")) {
            record_drivers = 1;
            record_overrides = 1;
        }
        if (!strcmp(info.argv[index], "+wave_record_driver_changes")) {
            record_driver_changes = 1;
            record_drivers = 1;
            record_overrides = 1;
        }
    }
    if (!output && !live) return 0;
#ifdef WAVE_WORKBENCH_VCS_PROBES
    dpi_execution = 1;
#endif
    time_precision = vpi_get(vpiTimePrecision, NULL);
    if (output) {
        recording = fopen(output, "wx");
        if (!recording) {
            recording_failed("cannot create recording", output);
            return 0;
        }
    }
    s_cb_data finish = { .reason = cbEndOfSimulation, .cb_rtn = on_end };
    if (!vpi_register_cb(&finish)) {
        recording_failed("completion callback unavailable", "");
        return on_end(NULL);
    }
    for (int index = 0; index < info.argc; ++index) {
        if (!strncmp(info.argv[index], watch_arg, sizeof(watch_arg) - 1) &&
            !watch_signal(info.argv[index] + sizeof(watch_arg) - 1, 0))
            return 0;
    }
    if (!watch_count) {
        recording_failed("select at least one +wave_watch signal", "");
        return 0;
    }
    if (record_overrides)
        for (size_t watch = 0; watch < watch_count; ++watch)
            if (!register_watch_overrides(&watches[watch])) return 0;
    int has_change_breakpoints = 0;
    if (live) {
        for (int index = 0; index < info.argc; ++index) {
            if (strncmp(info.argv[index], stop_arg, sizeof(stop_arg) - 1)) continue;
            const char *path = info.argv[index] + sizeof(stop_arg) - 1;
            size_t watch = 0;
            while (watch < watch_count && strcmp(path, watches[watch].path)) ++watch;
            if (watch == watch_count) {
                recording_failed("value-change breakpoint requires a watched signal", path);
                return 0;
            }
            watches[watch].break_on_change = 1;
            has_change_breakpoints = 1;
        }
    }
    for (int index = 0; index < info.argc && !failed; ++index)
        if (!strncmp(info.argv[index], scope_arg, sizeof(scope_arg) - 1))
            watch_statement_scope(info.argv[index] + sizeof(scope_arg) - 1);
    if (failed) return 0;
    mark_ambiguous_statement_sites();
#ifdef WAVE_WORKBENCH_VCS_NBA_TAGS
    if (!register_nba_targets()) return 0;
#endif
    if (record_driver_changes)
        for (size_t watch = 0; watch < watch_count; ++watch)
            register_driver_changes(&watches[watch]);
    if (recording && !write_recording_header()) {
        recording_failed("cannot write recording header", output);
        return 0;
    }
    ready = 1;
    if (live) {
        if (statement_scope_count && !dpi_execution) {
            fputs("wave-workbench {", stdout);
            write_statement_scopes(stdout);
            fputs("}\n", stdout);
        }
#ifdef WAVE_WORKBENCH_VCS_PROBES
        if (getenv("WAVE_WORKBENCH_LIVE_WRITE_PROBES")) {
            fputs("wave-workbench {\"writeProbes\":[", stdout);
            int first = 1;
            for (size_t index = 0; index < sizeof(probes) / sizeof(*probes); ++index) {
                const struct Probe *probe = &probes[index];
                if ((!strcmp(probe->kind, "blocking") || !strcmp(probe->kind, "nonblocking")) &&
                    *probe->signal && *probe->statement) {
                    fprintf(stdout, "%s{\"instance\":\"%s\",\"signal\":\"%s\",\"statementId\":\"%s\"}",
                            first ? "" : ",", probe->instance, probe->signal, probe->statement);
                    first = 0;
                }
            }
            fputs("]}\n", stdout);
        }
#endif
        if (time_precision < -15 || time_precision > 0)
            recording_failed("unsupported simulation time precision", "");
        else {
            on_next_slot(NULL);
            // Bind project breakpoints before the initial HDL writes.
            if (!failed && has_change_breakpoints) live_command_loop(SLOT_ENTRY, 0);
        }
    }
    return 0;
}

static int read_live_probe_args(char path[513], char tag[160]) {
    vpiHandle call = vpi_handle(vpiSysTfCall, NULL);
    vpiHandle args = call ? vpi_iterate(vpiArgument, call) : NULL;
    if (!args) return 0;
    vpiHandle path_arg = vpi_scan(args);
    vpiHandle tag_arg = path_arg ? vpi_scan(args) : NULL;
    if (!tag_arg) return 0;
    s_vpi_value value = { .format = vpiStringVal };
    vpi_get_value(path_arg, &value);
    const char *hex = value.value.str;
    size_t length = hex ? strnlen(hex, 1026) : 0;
    if (!length || length % 2 || length / 2 > 512 ||
        hex[strspn(hex, "0123456789abcdef")]) {
        vpi_free_object(args);
        return 0;
    }
    for (size_t index = 0; index < length; index += 2) {
        unsigned byte;
        if (sscanf(hex + index, "%2x", &byte) != 1 || byte == 0) {
            vpi_free_object(args);
            return 0;
        }
        path[index / 2] = (char)byte;
    }
    path[length / 2] = '\0';
    vpi_get_value(tag_arg, &value);
    const char *prefix = value.value.str;
    if (!prefix || strnlen(prefix, 160) == 160 ||
        prefix[strspn(prefix, "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_- ")]) {
        vpi_free_object(args);
        return 0;
    }
    strcpy(tag, prefix);
    vpi_free_object(args);
    return 1;
}

static int is_live_real(int type) {
#ifdef vpiShortRealVar
    if (type == vpiShortRealVar) return 1;
#endif
    return type == vpiRealVar;
}

static int read_live_real_bits(vpiHandle target, uint64_t *bits) {
    s_vpi_value value = { .format = vpiRealVal };
    s_vpi_error_info error;
    vpi_get_value(target, &value);
    if (vpi_chk_error(&error) || value.format != vpiRealVal) return 0;
    memcpy(bits, &value.value.real, sizeof(*bits));
    return 1;
}

static void emit_live_real(vpiHandle target, const char *tag) {
    uint64_t bits;
    if (read_live_real_bits(target, &bits)) {
        vpi_printf("%s r%016" PRIx64 "\n", tag, bits);
    } else {
        vpi_printf("%s ?\n", tag);
    }
}

static PLI_INT32 read_live_real(PLI_BYTE8 *user) {
    (void)user;
    char path[513], tag[160];
    if (!read_live_probe_args(path, tag)) return 0;
    vpiHandle target = vpi_handle_by_name(path, NULL);
    if (target && is_live_real(vpi_get(vpiType, target))) emit_live_real(target, tag);
    else vpi_printf("%s ?\n", tag);
    if (target) vpi_free_object(target);
    return 0;
}

static void encode_live_hex(char *output, const unsigned char *input) {
    static const char digits[] = "0123456789abcdef";
    while (*input) {
        *output++ = digits[*input >> 4];
        *output++ = digits[*input++ & 15];
    }
    *output = '\0';
}

static PLI_INT32 list_live_collection_keys(PLI_BYTE8 *user) {
    (void)user;
    char path[513], tag[160];
    if (!read_live_probe_args(path, tag)) return 0;
    vpiHandle array = vpi_handle_by_name(path, NULL);
    if (!array) return 0;
#if defined(vpiArrayType) && defined(vpiAssocArray)
    if (vpi_get(vpiArrayType, array) == vpiAssocArray) {
        vpiHandle elements = vpi_iterate(vpiMemoryWord, array);
        if (elements) {
            vpiHandle element;
            unsigned count = 0;
            while (count < 257 && (element = vpi_scan(elements))) {
                ++count;
                const unsigned char *name = (const unsigned char *)vpi_get_str(vpiFullName, element);
                if (name && strnlen((const char *)name, 513) < 513) {
                    char encoded[1025];
                    encode_live_hex(encoded, name);
                    vpi_printf("%s %s\n", tag, encoded);
                }
                vpi_free_object(element);
            }
            if (count == 257) vpi_free_object(elements);
        }
        vpi_printf("%s done\n", tag);
    }
#endif
    vpi_free_object(array);
    return 0;
}

#if defined(vpiArrayType) && defined(vpiAssocArray) && defined(vpiClassVar)
static vpiHandle find_live_collection_item(const char *path, const char **member) {
    char parent[513];
    for (const char *bracket = strchr(path, '['); bracket; bracket = strchr(bracket + 1, '[')) {
        const size_t length = (size_t)(bracket - path);
        memcpy(parent, path, length);
        parent[length] = '\0';
        vpiHandle array = vpi_handle_by_name(parent, NULL);
        if (!array) continue;
        vpiHandle elements = vpi_get(vpiArrayType, array) == vpiAssocArray
            ? vpi_iterate(vpiMemoryWord, array) : NULL;
        vpiHandle element = NULL;
        if (elements) {
            while ((element = vpi_scan(elements))) {
                const char *name = vpi_get_str(vpiFullName, element);
                const size_t size = name ? strlen(name) : 0;
                if (size > length && !strncmp(name, path, size) &&
                    (path[size] == '\0' || path[size] == '.')) {
                    *member = path + size;
                    vpi_free_object(elements);
                    break;
                }
                vpi_free_object(element);
            }
        }
        vpi_free_object(array);
        if (element) return element;
    }
    return NULL;
}

static const char *live_collection_kind(int type) {
    if (is_live_real(type)) return "REAL";
    if (type == vpiClassVar) return "CLASS";
    if (type == vpiStructVar) return "STRUCT";
    if (type == vpiUnionVar) return "UNION";
    return "BASE";
}

static void read_live_collection_scalar(vpiHandle target, int type, char token[16390]) {
    strcpy(token, "?");
    if (is_live_real(type)) {
        uint64_t bits;
        if (read_live_real_bits(target, &bits)) snprintf(token, 18, "r%016" PRIx64, bits);
        return;
    }
    const int string = type == vpiStringVar;
    s_vpi_value value = { .format = string ? vpiStringVal : vpiBinStrVal };
    s_vpi_error_info error;
    vpi_get_value(target, &value);
    if (vpi_chk_error(&error) || value.format != (string ? vpiStringVal : vpiBinStrVal) ||
        !value.value.str || strnlen(value.value.str, 8193) > 8192) return;
    token[0] = 's';
    if (!string) encode_live_hex(token + 1, (const unsigned char *)"'b");
    encode_live_hex(token + (string ? 1 : 5), (const unsigned char *)value.value.str);
}

struct LiveCollectionMembers {
    unsigned count;
    int truncated;
    // The directory uses full paths. A snapshot stores paths relative to the selected object.
    char *snapshot;
    size_t root_length;
    size_t length;
    vpiHandle ancestors[9];
};

static void list_live_packed_slices(struct LiveCollectionMembers *members, char path[513], size_t length,
                                    const struct PackedRange *ranges, size_t count) {
    if (count == 1) {
        char encoded[1025];
        encode_live_hex(encoded, (const unsigned char *)path);
        vpi_printf("member %s BASE\n", encoded);
        vpi_printf("packed %s %d %d\n", encoded, ranges->left, ranges->right);
        ++members->count;
        return;
    }
    const int step = ranges->left <= ranges->right ? 1 : -1;
    for (int64_t index = ranges->left;; index += step) {
        if (members->count == 128) {
            members->truncated = 1;
            break;
        }
        const int written = snprintf(path + length, 513 - length, "[%" PRId64 "]", index);
        if (written < 0 || (size_t)written >= 513 - length) {
            members->truncated = 1;
            break;
        }
        list_live_packed_slices(members, path, length + (size_t)written, ranges + 1, count - 1);
        if (index == ranges->right) break;
    }
    path[length] = '\0';
}

static void list_live_packed_member(struct LiveCollectionMembers *members, const char *path,
                                    const char *encoded, vpiHandle field, int type) {
    if (type != vpiReg && type != vpiBitVar && type != vpiPackedArrayVar && type != vpiEnumVar) return;
    const int size = vpi_get(vpiSize, field);
    if (size <= 1 || size > MAX_PACKED_WIDTH) return;
    struct PackedRange ranges[MAX_PACKED_DIMENSIONS];
    size_t count = read_declaration_ranges(field, size, ranges);
    if (!count && type == vpiEnumVar) {
        vpiHandle spec = vpi_handle(vpiTypespec, field);
        vpiHandle base = spec ? vpi_handle(vpiBaseTypespec, spec) : NULL;
        if (base) {
            count = read_declaration_ranges(base, size, ranges);
            vpi_free_object(base);
        }
        if (spec) vpi_free_object(spec);
        if (!count) {
            // VCS can omit enum base ranges. Its FSDB stores the enum as a width-based vector.
            ranges[0] = (struct PackedRange){ size - 1, 0 };
            count = 1;
        }
    }
    if (count == 1) {
        vpi_printf("packed %s %d %d\n", encoded, ranges[0].left, ranges[0].right);
    } else if (count > 1) {
        char slice[513];
        strcpy(slice, path);
        list_live_packed_slices(members, slice, strlen(slice), ranges, count);
    }
}

static void append_live_collection_field(struct LiveCollectionMembers *members, const char *path,
                                         vpiHandle field, int type, const char *reference) {
    char encoded[1025];
    if (!members->snapshot) {
        encode_live_hex(encoded, (const unsigned char *)path);
        vpi_printf("member %s %s\n", encoded, live_collection_kind(type));
        list_live_packed_member(members, path, encoded, field, type);
        return;
    }
    encode_live_hex(encoded, (const unsigned char *)path + members->root_length + 1);
    char token[16390];
    if (reference) strcpy(token, reference);
    else read_live_collection_scalar(field, type, token);
    const size_t remaining = 16384 - members->length;
    const int written = snprintf(members->snapshot + members->length, remaining,
                                 "%s=%s;", encoded, token);
    if (written < 0 || (size_t)written >= remaining) {
        members->snapshot[members->length] = '\0';
        members->truncated = 1;
    } else {
        members->length += (size_t)written;
    }
}

static void show_live_collection_members(const char *path, vpiHandle object, vpiHandle instance,
                                         unsigned depth, struct LiveCollectionMembers *members) {
    const int type = vpi_get(vpiType, object);
    members->ancestors[depth] = instance;
    vpiHandle fields = instance ? vpi_iterate(vpiVariables, instance) :
        type == vpiStructVar || type == vpiUnionVar ? vpi_iterate(vpiMember, object) : NULL;
    vpiHandle field;
    while (fields && (field = vpi_scan(fields))) {
        if (members->count == 128 || depth == 8 || (members->snapshot && members->truncated)) {
            members->truncated = 1;
            vpi_free_object(field);
            vpi_free_object(fields);
            break;
        }
        ++members->count;
        const char *name = vpi_get_str(vpiName, field);
        if (name) {
            char qualified[513];
            const int length = snprintf(qualified, sizeof(qualified), "%s.%s", path, name);
            if (length > 0 && (size_t)length < sizeof(qualified)) {
                const int field_type = vpi_get(vpiType, field);
                const int compound = field_type == vpiClassVar || field_type == vpiStructVar ||
                    field_type == vpiUnionVar;
                const char *token = compound ? "c" : NULL;
                vpiHandle child = NULL;
                int recursive = compound;
                char ancestor[] = "p0";
                if (field_type == vpiClassVar) {
                    child = vpi_handle(vpiClassObj, field);
                    if (!child) {
                        s_vpi_error_info error;
                        token = vpi_chk_error(&error) ? "?" : "n";
                        recursive = 0;
                    } else {
                        for (unsigned i = 0; i <= depth; ++i) {
                            if (members->ancestors[i] && vpi_compare_objects(members->ancestors[i], child)) {
                                ancestor[1] = (char)('0' + i);
                                token = ancestor;
                                recursive = 0;
                                break;
                            }
                        }
                    }
                }
                append_live_collection_field(members, qualified, field, field_type, token);
                if (recursive) show_live_collection_members(qualified, field, child, depth + 1, members);
                if (child) vpi_free_object(child);
            } else {
                members->truncated = 1;
            }
        }
        vpi_free_object(field);
    }
}
#endif

#if defined(vpiArrayType) && defined(vpiAssocArray) && defined(vpiClassVar)
static vpiHandle live_collection_handle(char *path, int direct, vpiHandle *element) {
    const char *member;
    *element = find_live_collection_item(path, &member);
    if (*element) return *member ? vpi_handle_by_name((char *)member + 1, *element) : *element;
    return direct ? vpi_handle_by_name(path, NULL) : NULL;
}

static void read_live_collection_target(const char *path, vpiHandle target, vpiHandle pinned,
                                        char token[16390], int listing) {
    strcpy(token, "?");
    if (target) {
        const int type = vpi_get(vpiType, target);
        vpiHandle instance = pinned ? pinned : type == vpiClassVar ? vpi_handle(vpiClassObj, target) : NULL;
        s_vpi_error_info error;
        const int null_reference = type == vpiClassVar && !instance && !vpi_chk_error(&error);
        if (listing) {
            char encoded[1025];
            encode_live_hex(encoded, (const unsigned char *)path);
            vpi_printf("member %s %s\n", encoded, live_collection_kind(type));
            struct LiveCollectionMembers members = { 0 };
            show_live_collection_members(path, target, instance, 0, &members);
            vpi_printf("member_limit %d\n", members.truncated);
        } else {
            if (type == vpiClassVar && !instance) {
                if (null_reference) strcpy(token, "null");
            } else if (instance || type == vpiStructVar || type == vpiUnionVar) {
                strcpy(token, "a");
                struct LiveCollectionMembers members = {
                    .snapshot = token, .root_length = strlen(path), .length = 1,
                };
                show_live_collection_members(path, target, instance, 0, &members);
                if (members.truncated) strcat(token, "!");
            } else {
                read_live_collection_scalar(target, type, token);
            }
        }
        if (instance && !pinned) vpi_free_object(instance);
    }
}

static void get_live_collection_value(char *path, char token[16390], int listing, int direct) {
    vpiHandle element;
    vpiHandle target = live_collection_handle(path, direct, &element);
    read_live_collection_target(path, target, NULL, token, listing);
    if (target && target != element) vpi_free_object(target);
    if (element) vpi_free_object(element);
}

#define LIVE_COLLECTION_STATEMENTS 4096
#define LIVE_COLLECTION_CLASSES 64
#define LIVE_COLLECTION_WRITE_SITES 16384
#define LIVE_COLLECTION_SCAN_LIMIT 100000
#define LIVE_COLLECTION_ALIAS_MODULES 128
struct LiveCollectionScope {
    char path[513];
    char classes[LIVE_COLLECTION_CLASSES][513];
    size_t class_count;
    size_t count;
    unsigned unavailable;
    unsigned active;
    int reported_scan_limit;
    vpiHandle end_slot;
    char alias_modules[LIVE_COLLECTION_ALIAS_MODULES][513];
    size_t alias_module_count;
};
struct LiveCollectionWatch {
    struct LiveCollectionScope *scope;
    char path[513];
    char tag[160];
    char previous[16390];
    vpiHandle pinned;
    size_t member_offset;
    int reference;
    char pinned_reference[18];
};
static struct LiveCollectionScope collection_scopes[16];
static struct LiveCollectionWatch collection_watches[128];
struct LiveCollectionWriteSite {
    vpiHandle statement;
    struct LiveCollectionRoutine *routine;
    char *target;
    char *formal;
    uint32_t registered;
};
static struct LiveCollectionWriteSite collection_write_sites[LIVE_COLLECTION_WRITE_SITES];
static size_t collection_write_count;
static size_t collection_nodes_scanned;
static int collection_scan_limited;
struct LiveCollectionRoutine {
    char *name;
    vpiHandle body;
    uint32_t registered;
    struct LiveCollectionForwarding *forwarding;
};
static struct LiveCollectionRoutine collection_indexed_routines[4096];
static size_t collection_routine_count;
static unsigned collection_routine_depth;
static struct LiveCollectionRoutine *collection_scanning_routine;
struct LiveCollectionForwarding {
    struct LiveCollectionForwarding *next;
    struct LiveCollectionRoutine *routine;
    char *actual;
    char *formal;
    uint32_t registered;
};
static struct LiveCollectionForwarding collection_forwarding_sites[LIVE_COLLECTION_WRITE_SITES];
static size_t collection_forwarding_count;

static void watch_live_collection_classes(struct LiveCollectionWatch *watch);

static void read_live_class_reference(vpiHandle handle, char *token) {
    strcpy(token, "?");
    if (!handle || vpi_get(vpiType, handle) != vpiClassVar) return;
    s_vpi_error_info error;
    s_vpi_value value = { .format = vpiBinStrVal };
    vpi_get_value(handle, &value);
    if (vpi_chk_error(&error) || value.format != vpiBinStrVal || !value.value.str) return;
    const char *bits = value.value.str;
    const size_t width = strnlen(bits, 65);
    if (!width || width > 64 || strspn(bits, "01") != width) return;
    const uint64_t reference = strtoull(bits, NULL, 2);
    if (reference) snprintf(token, 18, "h%016" PRIx64, reference);
    else strcpy(token, "null");
}

static void read_live_collection_watch(struct LiveCollectionWatch *watch, char token[16390]) {
    if (!watch->pinned) {
        if (watch->reference) {
            vpiHandle element;
            vpiHandle target = live_collection_handle(watch->path, 1, &element);
            read_live_class_reference(target, token);
            if (target && target != element) vpi_free_object(target);
            if (element) vpi_free_object(element);
            return;
        }
        get_live_collection_value(watch->path, token, 0, 1);
        return;
    }
    char *member = watch->path + watch->member_offset;
    if (watch->reference && !*member) {
        strcpy(token, watch->pinned_reference);
        return;
    }
    vpiHandle target = *member ? vpi_handle_by_name(member + 1, watch->pinned) : watch->pinned;
    if (watch->reference) read_live_class_reference(target, token);
    else read_live_collection_target(watch->path, target, *member ? NULL : watch->pinned, token, 0);
    if (*member && target) vpi_free_object(target);
}

static void sample_live_collections(struct LiveCollectionScope *scope) {
    static const char *units[] = { "fs", "ps", "ns", "us", "ms", "s" };
    static const int multipliers[] = { 1, 10, 100 };
    const int offset = vpi_get(vpiTimePrecision, NULL) + 15;
    if (offset < 0 || offset > 15) return;
    const uint64_t now = tick();
    for (size_t i = 0; i < sizeof(collection_watches) / sizeof(*collection_watches); ++i) {
        struct LiveCollectionWatch *watch = &collection_watches[i];
        if (watch->scope != scope) continue;
        char token[16390];
        read_live_collection_watch(watch, token);
        if (strcmp(watch->previous, token)) {
            strcpy(watch->previous, token);
            vpi_printf("%s %" PRIu64 " %d%s %s\n", watch->tag, now,
                       multipliers[offset % 3], units[offset / 3], token);
        }
    }
}

static PLI_INT32 on_live_collection_end_slot(p_cb_data event) {
    struct LiveCollectionScope *scope = (struct LiveCollectionScope *)event->user_data;
    scope->end_slot = NULL;
    sample_live_collections(scope);
    return 0;
}

static PLI_INT32 on_live_collection_statement(p_cb_data event) {
    struct LiveCollectionScope *scope = (struct LiveCollectionScope *)event->user_data;
    if (!scope->active) return 0;
    for (size_t i = 0; i < sizeof(collection_watches) / sizeof(*collection_watches); ++i)
        if (collection_watches[i].scope == scope) watch_live_collection_classes(&collection_watches[i]);
    sample_live_collections(scope);
    if (!scope->end_slot) {
        s_cb_data end_slot = {
            .reason = cbReadOnlySynch, .cb_rtn = on_live_collection_end_slot, .time = &zero_delay,
            .user_data = event->user_data,
        };
        scope->end_slot = vpi_register_cb(&end_slot);
    }
    return 0;
}

static void watch_live_collection_callback(vpiHandle object, int reason,
                                           struct LiveCollectionScope *scope) {
    if (!object || scope->count == LIVE_COLLECTION_STATEMENTS) {
        ++scope->unavailable;
        return;
    }
    s_cb_data data = {
        .reason = reason, .cb_rtn = on_live_collection_statement, .obj = object,
        .time = &zero_delay, .user_data = (PLI_BYTE8 *)scope,
    };
    vpiHandle callback = vpi_register_cb(&data);
    if (callback) ++scope->count;
    else ++scope->unavailable;
}

static void watch_live_collection_statement(vpiHandle statement, void *context) {
    watch_live_collection_callback(statement, cbStmt, context);
}

static void watch_live_collection_class(vpiHandle definition, struct LiveCollectionScope *scope) {
    const char *name = vpi_get_str(vpiFullName, definition);
    if (!name || strnlen(name, 513) >= 513) return;
    for (size_t i = 0; i < scope->class_count; ++i)
        if (!strcmp(name, scope->classes[i])) return;
    if (scope->class_count == LIVE_COLLECTION_CLASSES) return;
    strcpy(scope->classes[scope->class_count++], name);
    vpiHandle methods = vpi_iterate(vpiMethods, definition), method;
    while (methods && (method = vpi_scan(methods)))
        visit_statement(vpi_handle(vpiStmt, method), scope, 0, watch_live_collection_statement);
    vpiHandle base = vpi_handle(vpiExtends, definition);
    if (base) {
        watch_live_collection_class(base, scope);
        vpi_free_object(base);
    }
}

// Find hierarchy boundaries while treating each indexed or quoted selector as one component.
static char *live_collection_path_delimiter(char *path, char delimiter) {
    unsigned brackets = 0;
    int quoted = 0;
    for (; *path; ++path) {
        if (quoted && *path == '\\' && path[1]) { ++path; continue; }
        if (*path == '"') quoted = !quoted;
        if (quoted) continue;
        if (*path == '[') ++brackets;
        if (*path == ']' && brackets) --brackets;
        if (*path == delimiter && !brackets) break;
    }
    return path;
}

static char *live_collection_path_boundary(char *path) {
    return live_collection_path_delimiter(path, '.');
}

static void watch_live_collection_classes(struct LiveCollectionWatch *watch) {
    struct LiveCollectionScope *scope = watch->scope;
    char prefix[513];
    strcpy(prefix, watch->path);
    for (char *part = prefix + strlen(scope->path); *part;) {
        char *end = live_collection_path_boundary(part + 1);
        const char saved = *end;
        *end = '\0';
        vpiHandle element;
        vpiHandle object = live_collection_handle(prefix, 1, &element);
        if (object && vpi_get(vpiType, object) == vpiClassVar) {
            vpiHandle instance = vpi_handle(vpiClassObj, object);
            vpiHandle spec = vpi_handle(vpiTypespec, object);
            vpiHandle declared = spec ? vpi_handle(vpiClassDefn, spec) : NULL;
            vpiHandle actual = instance ? vpi_handle(vpiClassDefn, instance) : NULL;
            if (declared) {
                watch_live_collection_class(declared, scope);
                vpi_free_object(declared);
            }
            if (actual) {
                watch_live_collection_class(actual, scope);
                vpi_free_object(actual);
            }
            if (spec) vpi_free_object(spec);
            if (instance) vpi_free_object(instance);
        }
        if (object && object != element) vpi_free_object(object);
        if (element) vpi_free_object(element);
        *end = saved;
        part = end;
    }
}

static void visit_live_collection_routines(vpiHandle module, void *context,
                                          void (*visit)(vpiHandle, void *)) {
    // VCS exposes routines, including DPI exports, through the combined
    // relation even where the separate task and function iterators are empty.
    vpiHandle routines = vpi_iterate(vpiTaskFunc, module);
    if (routines) {
        vpiHandle entry;
        while ((entry = vpi_scan(routines))) visit(entry, context);
        return;
    }
    const int kinds[] = { vpiTask, vpiFunction };
    for (size_t i = 0; i < sizeof(kinds) / sizeof(*kinds); ++i) {
        vpiHandle entries = vpi_iterate(kinds[i], module), entry;
        while (entries && (entry = vpi_scan(entries)))
            visit(entry, context);
    }
}

static void watch_live_collection_routine(vpiHandle routine, void *context) {
    vpiHandle body = vpi_handle(vpiStmt, routine);
    visit_statement(body, context, 0, watch_live_collection_statement);
#ifdef cbStartOfFrame
    // VCS can skip repeated cbStmt events for a routine with one assignment.
    // The next frame entry observes the preceding call's write in that slot.
    if (body && vpi_get(vpiType, body) == vpiAssignment)
        watch_live_collection_callback(routine, cbStartOfFrame, context);
#endif
}

static void watch_live_collection_scope(vpiHandle module, struct LiveCollectionScope *scope) {
    vpiHandle processes = vpi_iterate(vpiProcess, module), process;
    while (processes && (process = vpi_scan(processes)))
        visit_statement(vpi_handle(vpiStmt, process), scope, 0, watch_live_collection_statement);
    visit_live_collection_routines(module, scope, watch_live_collection_routine);
    vpiHandle classes = vpi_iterate(vpiClassDefn, module), definition;
    while (classes && (definition = vpi_scan(classes))) watch_live_collection_class(definition, scope);
    vpiHandle generated = vpi_iterate(vpiGenScope, module), block;
    while (generated && (block = vpi_scan(generated))) watch_live_collection_scope(block, scope);
}

// Copy only the writable path. Keep selectors, including quoted keys and index
// expressions, so that a later lookup can retain exact module array indices.
static const char *collection_write_path(const char *input, char path[513]) {
    const char *start = skip_override_space(input);
    if (!strncmp(start, "$root.", 6)) start += 6;
    size_t used = 0;
    do {
        if (used) path[used++] = '.';
        if (!isalpha((unsigned char)*start) && *start != '_' && *start != '$') return NULL;
        do {
            if (used == 512) return NULL;
            path[used++] = *start++;
        } while (isalnum((unsigned char)*start) || *start == '_' || *start == '$');
        start = skip_override_space(start);
        while (*start == '[') {
            unsigned depth = 0;
            int quoted = 0;
            do {
                if (!*start || used == 512) return NULL;
                const char current = *start++;
                path[used++] = current;
                if (quoted && current == '\\') {
                    if (!*start || used == 512) return NULL;
                    path[used++] = *start++;
                } else if (current == '"') quoted = !quoted;
                else if (!quoted && current == '[') ++depth;
                else if (!quoted && current == ']') --depth;
            } while (depth);
            start = skip_override_space(start);
        }
        if (*start != '.') break;
        start = skip_override_space(start + 1);
        if (used >= 511) return NULL;
    } while (*start);
    path[used] = '\0';
    return start;
}

static void index_live_collection_write(vpiHandle statement, void *context);

static int count_live_collection_node(void) {
    if (collection_scan_limited) return 0;
    if (collection_nodes_scanned == LIVE_COLLECTION_SCAN_LIMIT) {
        collection_scan_limited = 1;
        return 0;
    }
    ++collection_nodes_scanned;
    return 1;
}

static struct LiveCollectionRoutine *index_live_collection_routine(vpiHandle routine, const char *owner) {
    const char *name = vpi_get_str(vpiFullName, routine);
    if (!name || strnlen(name, 513) >= 513) return NULL;
    for (size_t i = 0; i < collection_routine_count; ++i)
        if (!strcmp(collection_indexed_routines[i].name, name)) return &collection_indexed_routines[i];
    if (collection_routine_depth == MAX_STATEMENT_DEPTH ||
        collection_routine_count == sizeof(collection_indexed_routines) / sizeof(*collection_indexed_routines)) {
        collection_scan_limited = 1;
        return NULL;
    }
    char *saved = strdup(name);
    if (!saved) {
        collection_scan_limited = 1;
        return NULL;
    }
    struct LiveCollectionRoutine *entry = &collection_indexed_routines[collection_routine_count++];
    entry->name = saved;
    entry->body = vpi_handle(vpiStmt, routine);
    vpiHandle scope = vpi_handle(vpiScope, routine);
    const char *scope_name = scope ? vpi_get_str(vpiFullName, scope) : NULL;
    char scope_path[513];
    if (scope_name && strnlen(scope_name, sizeof(scope_path)) < sizeof(scope_path)) {
        strcpy(scope_path, scope_name);
        owner = scope_path;
    }
    if (scope) vpi_free_object(scope);
    struct LiveCollectionRoutine *caller = collection_scanning_routine;
    collection_scanning_routine = entry;
    ++collection_routine_depth;
    visit_statement(entry->body, (void *)owner, 0, index_live_collection_write);
    --collection_routine_depth;
    collection_scanning_routine = caller;
    return entry;
}

static void remember_live_collection_write(vpiHandle statement, struct LiveCollectionRoutine *routine,
                                           const char *target, const char *formal) {
    if (formal) {
        for (size_t i = 0; i < collection_write_count; ++i)
            if (collection_write_sites[i].routine == routine &&
                collection_write_sites[i].formal &&
                !strcmp(collection_write_sites[i].target, target) &&
                !strcmp(collection_write_sites[i].formal, formal)) return;
    }
    char *saved = strdup(target);
    char *saved_formal = formal ? strdup(formal) : NULL;
    if (!saved || (formal && !saved_formal) || collection_write_count == LIVE_COLLECTION_WRITE_SITES) {
        free(saved);
        free(saved_formal);
        collection_scan_limited = 1;
        return;
    }
    collection_write_sites[collection_write_count++] = (struct LiveCollectionWriteSite) {
        .statement = statement, .routine = routine, .target = saved, .formal = saved_formal,
    };
}

static void remember_live_collection_forwarding(struct LiveCollectionRoutine *caller,
                                                struct LiveCollectionRoutine *callee,
                                                const char *actual, const char *formal) {
    for (struct LiveCollectionForwarding *edge = caller->forwarding; edge; edge = edge->next)
        if (edge->routine == callee && !strcmp(edge->actual, actual) &&
            !strcmp(edge->formal, formal)) return;
    char *saved_actual = strdup(actual);
    char *saved_formal = strdup(formal);
    if (!saved_actual || !saved_formal || collection_forwarding_count == LIVE_COLLECTION_WRITE_SITES) {
        free(saved_actual);
        free(saved_formal);
        collection_scan_limited = 1;
        return;
    }
    struct LiveCollectionForwarding *edge = &collection_forwarding_sites[collection_forwarding_count++];
    *edge = (struct LiveCollectionForwarding) {
        .next = caller->forwarding, .routine = callee, .actual = saved_actual, .formal = saved_formal,
    };
    caller->forwarding = edge;
}

static const char *collection_call_arg_end(const char *text) {
    unsigned depth = 0;
    int quoted = 0;
    for (; *text; ++text) {
        if (quoted && *text == '\\' && text[1]) { ++text; continue; }
        if (*text == '"') { quoted = !quoted; continue; }
        if (quoted) continue;
        if (!depth && (*text == ',' || *text == ')')) return text;
        if (*text == '(' || *text == '[' || *text == '{') ++depth;
        else if (depth && (*text == ')' || *text == ']' || *text == '}')) --depth;
    }
    return NULL;
}

static void index_live_collection_call_bindings(vpiHandle call, vpiHandle routine,
                                                 struct LiveCollectionRoutine *entry) {
    if (!entry || !entry->body || collection_scan_limited) return;
    vpiHandle formals = vpi_iterate(vpiIODecl, routine);
    if (!formals) return;
    // VCS can omit an XMR ref actual from vpiArgument. It decompiles both
    // positional and named calls in formal order on this build.
    const char *text = vpi_get_str(vpiDecompile, call);
    char *saved = text && strnlen(text, 32769) <= 32768 ? strdup(text) : NULL;
    const char *actual = saved ? strchr(saved, '(') : NULL;
    vpiHandle formal = NULL;
    while (actual && !collection_scan_limited && (formal = vpi_scan(formals))) {
        ++actual;
        const char *end = collection_call_arg_end(actual);
        const int direction = vpi_get(vpiDirection, formal);
        if (end && (direction == vpiInout || direction == vpiRef)) {
            char target[513];
            const char *path_end = collection_write_path(actual, target);
            const char *formal_name = vpi_get_str(vpiName, formal);
            if (formal_name && *formal_name && path_end == end) {
                if (strchr(target, '.'))
                    remember_live_collection_write(NULL, entry, target, formal_name);
                struct LiveCollectionRoutine *caller = collection_scanning_routine;
                if (caller) remember_live_collection_forwarding(caller, entry, target, formal_name);
            }
        }
        vpi_free_object(formal);
        if (!end || *end == ')' || collection_scan_limited) break;
        actual = end;
    }
    // vpi_scan releases an exhausted iterator. Otherwise close it explicitly.
    if (!actual || formal) vpi_free_object(formals);
    free(saved);
}

static void index_live_collection_expression(vpiHandle expression, const char *owner, unsigned depth);

static void index_live_collection_expression_list(vpiHandle entries, const char *owner, unsigned depth) {
    vpiHandle entry;
    while (!collection_scan_limited && entries && (entry = vpi_scan(entries)))
        index_live_collection_expression(entry, owner, depth);
    if (entries && collection_scan_limited) vpi_free_object(entries);
}

static int collection_indexed_expression_type(int type) {
    // VCS preserves the element's variable type on many unpacked selects.
    return is_statement_storage(type) || is_statement_bit_select(type) ||
        type == vpiMemoryWord || type == vpiVarSelect || type == vpiIntVar ||
        type == vpiByteVar || type == vpiShortIntVar || type == vpiLongIntVar ||
        type == vpiEnumVar || type == vpiStringVar || type == vpiRealVar ||
        type == vpiShortRealVar || type == vpiStructVar || type == vpiUnionVar || type == vpiClassVar;
}

static void index_live_collection_expression(vpiHandle expression, const char *owner, unsigned depth) {
    if (!expression) return;
    if (depth == MAX_STATEMENT_DEPTH) collection_scan_limited = 1;
    if (!count_live_collection_node()) {
        vpi_free_object(expression);
        return;
    }
    const int type = vpi_get(vpiType, expression);
    if (type == vpiFuncCall || type == vpiTaskCall) {
        vpiHandle routine = vpi_handle(type == vpiFuncCall ? vpiFunction : vpiTask, expression);
        if (routine) {
            struct LiveCollectionRoutine *entry = index_live_collection_routine(routine, owner);
            index_live_collection_call_bindings(expression, routine, entry);
            vpi_free_object(routine);
        }
    }
    if (type == vpiOperation || type == vpiFuncCall || type == vpiSysFuncCall ||
        type == vpiTaskCall || type == vpiSysTaskCall) {
        index_live_collection_expression_list(vpi_iterate(
            type == vpiOperation ? vpiOperand : vpiArgument, expression), owner, depth + 1);
    } else if (type == vpiPartSelect || type == vpiIndexedPartSelect) {
        // VCS can flatten an indexed part select into vpiPartSelect and put
        // its base and width in the left and right range relationships.
        index_live_collection_expression(vpi_handle(vpiParent, expression), owner, depth + 1);
        index_live_collection_expression(vpi_handle(
            type == vpiPartSelect ? vpiLeftRange : vpiBaseExpr, expression), owner, depth + 1);
        index_live_collection_expression(vpi_handle(
            type == vpiPartSelect ? vpiRightRange : vpiWidthExpr, expression), owner, depth + 1);
    } else if (collection_indexed_expression_type(type)) {
        vpiHandle indices = vpi_iterate(vpiIndex, expression);
        if (indices) index_live_collection_expression_list(indices, owner, depth + 1);
        else index_live_collection_expression(vpi_handle(vpiIndex, expression), owner, depth + 1);
    }
    vpi_free_object(expression);
}

static void index_live_collection_write(vpiHandle statement, void *context) {
    if (!statement) {
        collection_scan_limited = 1;
        return;
    }
    if (!count_live_collection_node()) return;
    const int type = vpi_get(vpiType, statement);
    const char *owner = context;
    switch (type) {
    case vpiTaskCall:
    case vpiSysTaskCall:
    case vpiFuncCall:
    case vpiSysFuncCall:
        index_live_collection_expression(statement, owner, 0);
        return;
    case vpiIf:
    case vpiIfElse:
    case vpiFor:
    case vpiWhile:
    case vpiWait:
        index_live_collection_expression(vpi_handle(vpiCondition, statement), owner, 0);
        return;
    case vpiAssignment:
        index_live_collection_expression(vpi_handle(vpiRhs, statement), owner, 0);
        if (collection_scan_limited) return;
        break;
    default:
        return;
    }
    const size_t owner_length = strlen(owner);
    char target[513];
    vpiHandle lhs = vpi_handle(vpiLhs, statement);
    const char *full = lhs ? vpi_get_str(vpiFullName, lhs) : NULL;
    const int local = full && !strncmp(full, owner, owner_length) && full[owner_length] == '.';
    index_live_collection_expression(lhs, owner, 0);
    if (local || collection_scan_limited) return;
    // VCS can repeat the destination module prefix in the full name of an
    // XMR select. The decompiled left-hand side carries the original path.
    const char *text = vpi_get_str(vpiDecompile, statement);
    if (!text) return;
    const char *end = collection_write_path(text, target);
    if (!end || !(*end == '=' || !strncmp(end, "<=", 2))) return;
    if (!strchr(target, '.') ||
        (!strncmp(target, owner, owner_length) && target[owner_length] == '.')) return;
    struct LiveCollectionRoutine *routine = collection_scanning_routine;
    remember_live_collection_write(statement, routine && routine->body == statement ? routine : NULL,
                                   target, NULL);
}

static void index_live_collection_scope_routine(vpiHandle routine, void *context) {
    if (!collection_scan_limited) index_live_collection_routine(routine, context);
}

static void index_live_collection_writes(vpiHandle parent) {
    const int kinds[] = { vpiModule, vpiGenScope };
    for (size_t i = 0; i < sizeof(kinds) / sizeof(*kinds); ++i) {
        if (!parent && kinds[i] == vpiGenScope) continue;
        vpiHandle scopes = vpi_iterate(kinds[i], parent), scope;
        while (!collection_scan_limited && scopes && (scope = vpi_scan(scopes))) {
            if (!count_live_collection_node()) break;
            const char *name = vpi_get_str(vpiFullName, scope);
            if (name && strnlen(name, 513) < 513) {
                char owner[513];
                strcpy(owner, name);
                vpiHandle processes = vpi_iterate(vpiProcess, scope), process;
                while (!collection_scan_limited && processes && (process = vpi_scan(processes)))
                    visit_statement(vpi_handle(vpiStmt, process), owner, 0, index_live_collection_write);
                if (processes && collection_scan_limited) vpi_free_object(processes);
                if (!collection_scan_limited)
                    visit_live_collection_routines(scope, owner, index_live_collection_scope_routine);
            }
            index_live_collection_writes(scope);
        }
        if (scopes && collection_scan_limited) vpi_free_object(scopes);
    }
}

static int collection_write_overlaps(const char *target, const char *selected) {
    char write_path[513], watch_path[513];
    strcpy(write_path, target);
    strcpy(watch_path, selected);
    char *write = write_path, *watch = watch_path;
    for (;;) {
        char *next_write = live_collection_path_boundary(write);
        char *next_watch = live_collection_path_boundary(watch);
        const int write_leaf = *next_write == '\0', watch_leaf = *next_watch == '\0';
        *next_write = *next_watch = '\0';
        write[strcspn(write, "[")] = '\0';
        watch[strcspn(watch, "[")] = '\0';
        if (strcmp(write, watch)) return 0;
        if (write_leaf || watch_leaf) return 1;
        write = next_write + 1;
        watch = next_watch + 1;
    }
}

static void watch_live_collection_binding(struct LiveCollectionRoutine *routine, const char *formal,
                                           struct LiveCollectionScope *scope, uint32_t bit, unsigned depth) {
    if (!(routine->registered & bit)) {
        visit_statement(routine->body, scope, 0, watch_live_collection_statement);
        routine->registered |= bit;
    }
    const size_t length = strlen(formal);
    for (struct LiveCollectionForwarding *edge = routine->forwarding; edge; edge = edge->next) {
        if ((edge->registered & bit) || strncmp(edge->actual, formal, length)) continue;
        const char suffix = edge->actual[length];
        if (suffix && suffix != '.' && suffix != '[') continue;
        if (depth == MAX_STATEMENT_DEPTH) {
            ++scope->unavailable;
            continue;
        }
        edge->registered |= bit;
        watch_live_collection_binding(edge->routine, edge->formal, scope, bit, depth + 1);
    }
}

static void watch_external_collection_writes(struct LiveCollectionScope *scope, const char *owner,
                                             const char *path) {
    if (!collection_nodes_scanned) index_live_collection_writes(NULL);
    if (collection_scan_limited && !scope->reported_scan_limit) {
        ++scope->unavailable;
        scope->reported_scan_limit = 1;
    }
    const uint32_t bit = UINT32_C(1) << (scope - collection_scopes);
    const size_t length = strlen(owner);
    for (size_t i = 0; i < collection_write_count; ++i) {
        struct LiveCollectionWriteSite *site = &collection_write_sites[i];
        if (!(site->registered & bit) && !strncmp(site->target, owner, length) &&
            site->target[length] == '.' &&
            collection_write_overlaps(site->target + length + 1, path + length + 1)) {
            if (site->formal) {
                watch_live_collection_binding(site->routine, site->formal, scope, bit, 0);
            } else {
                watch_live_collection_statement(site->statement, scope);
#ifdef cbStartOfFrame
                if (site->routine) {
                    vpiHandle routine = vpi_handle_by_name(site->routine->name, NULL);
                    if (routine) {
                        watch_live_collection_callback(routine, cbStartOfFrame, scope);
                        vpi_free_object(routine);
                    }
                }
#endif
            }
            site->registered |= bit;
        }
    }
}

static int compatible_live_alias_class(vpiHandle declared, vpiHandle actual_class) {
    int compatible = 0;
    vpiHandle base = actual_class;
    for (unsigned depth = 0; declared && base && depth < MAX_STATEMENT_DEPTH; ++depth) {
        compatible = vpi_compare_objects(base, declared);
        vpiHandle next = compatible ? NULL : vpi_handle(vpiExtends, base);
        if (base != actual_class) vpi_free_object(base);
        base = next;
    }
    if (base && base != actual_class) vpi_free_object(base);
    return compatible;
}

static int compatible_live_alias(vpiHandle variable, vpiHandle pinned, vpiHandle actual_class) {
    const int type = vpi_get(vpiType, variable);
    vpiHandle declared = NULL;
    if (type == vpiClassVar) {
        vpiHandle object = vpi_handle(vpiClassObj, variable);
        const int same_object = object && vpi_compare_objects(object, pinned);
        if (object) vpi_free_object(object);
        if (same_object) return 1;
        declared = vpi_handle(vpiClassDefn, variable);
    } else if (type == vpiArrayVar) {
        vpiHandle spec = vpi_handle(vpiTypespec, variable);
        for (unsigned depth = 0; spec && depth < MAX_STATEMENT_DEPTH; ++depth) {
            const int spec_type = vpi_get(vpiType, spec);
            vpiHandle element = spec_type == vpiArrayTypespec ? vpi_handle(vpiElemTypespec, spec) : NULL;
            if (spec_type == vpiClassTypespec) declared = vpi_handle(vpiClassDefn, spec);
            vpi_free_object(spec);
            spec = element;
        }
        if (spec) vpi_free_object(spec);
    }
    const int compatible = compatible_live_alias_class(declared, actual_class);
    if (declared) vpi_free_object(declared);
    return compatible;
}

static void watch_live_alias_module(vpiHandle module, const char *path, struct LiveCollectionScope *scope) {
    if (!strcmp(path, scope->path)) return;
    for (size_t i = 0; i < scope->alias_module_count; ++i)
        if (!strcmp(path, scope->alias_modules[i])) return;
    if (scope->alias_module_count == LIVE_COLLECTION_ALIAS_MODULES) {
        ++scope->unavailable;
        return;
    }
    strcpy(scope->alias_modules[scope->alias_module_count++], path);
    watch_live_collection_scope(module, scope);
}

struct LiveAliasRoutineScan {
    struct LiveCollectionWatch *watch;
    vpiHandle actual_class;
    size_t *remaining;
    int found;
};

static void find_live_alias_routine(vpiHandle routine, void *context) {
    struct LiveAliasRoutineScan *scan = context;
    if (scan->found || !*scan->remaining) return;
    --*scan->remaining;
    vpiHandle variables = vpi_iterate(vpiVariables, routine), variable;
    while (*scan->remaining && variables && (variable = vpi_scan(variables))) {
        --*scan->remaining;
        scan->found = compatible_live_alias(variable, scan->watch->pinned, scan->actual_class);
        vpi_free_object(variable);
        if (scan->found) break;
    }
    if (variables && (scan->found || !*scan->remaining)) vpi_free_object(variables);
}

static void watch_live_aliases(vpiHandle parent, struct LiveCollectionWatch *watch, vpiHandle actual_class,
                               size_t *remaining) {
    const int kinds[] = { vpiModule, vpiGenScope };
    for (size_t i = 0; *remaining && i < sizeof(kinds) / sizeof(*kinds); ++i) {
        if (!parent && kinds[i] == vpiGenScope) continue;
        vpiHandle modules = vpi_iterate(kinds[i], parent), module;
        while (*remaining && modules && (module = vpi_scan(modules))) {
            --*remaining;
            const char *name = vpi_get_str(vpiFullName, module);
            if (name && strnlen(name, 513) < 513) {
                char owner[513];
                strcpy(owner, name);
                vpiHandle variables = vpi_iterate(vpiVariables, module), variable;
                while (*remaining && variables && (variable = vpi_scan(variables))) {
                    --*remaining;
                    if (compatible_live_alias(variable, watch->pinned, actual_class)) {
                        watch_live_alias_module(module, owner, watch->scope);
                        const char *alias = vpi_get_str(vpiFullName, variable);
                        if (alias && strnlen(alias, 513) < 513 &&
                            !strncmp(alias, owner, strlen(owner)) && alias[strlen(owner)] == '.') {
                            char selector[513];
                            const int written = snprintf(selector, sizeof(selector), "%s%s", alias,
                                                         watch->path + watch->member_offset);
                            if (written > 0 && (size_t)written < sizeof(selector))
                                watch_external_collection_writes(watch->scope, owner, selector);
                        }
                    }
                    vpi_free_object(variable);
                }
                if (variables && !*remaining) vpi_free_object(variables);
                if (strcmp(owner, watch->scope->path)) {
                    struct LiveAliasRoutineScan scan = { watch, actual_class, remaining, 0 };
                    visit_live_collection_routines(module, &scan, find_live_alias_routine);
                    if (scan.found) watch_live_alias_module(module, owner, watch->scope);
                }
            }
            watch_live_aliases(module, watch, actual_class, remaining);
            vpi_free_object(module);
        }
        if (modules && !*remaining) vpi_free_object(modules);
    }
}

static PLI_INT32 add_live_collection_watch(PLI_BYTE8 *user) {
    char path[513], tag[160];
    if (!read_live_probe_args(path, tag)) return 0;
    const int pin = user && !strncmp(user, "pin", 3);
    const int reference = user && strstr(user, "reference");
    char *boundary = pin ? live_collection_path_delimiter(path, '|') : NULL;
    if (pin && (!*boundary || boundary == path || (boundary[1] && boundary[1] != '.'))) return 0;
    if (pin) memmove(boundary, boundary + 1, strlen(boundary));
    struct LiveCollectionWatch *watch = NULL;
    for (size_t i = 0; i < sizeof(collection_watches) / sizeof(*collection_watches); ++i) {
        if (!collection_watches[i].scope && !watch) watch = &collection_watches[i];
        if (collection_watches[i].scope && !strcmp(collection_watches[i].tag, tag)) return 0;
    }
    char module_path[513];
    strcpy(module_path, path);
    vpiHandle module = NULL;
    char *boundaries[sizeof(module_path)];
    size_t boundary_count = 0;
    for (char *dot = live_collection_path_boundary(module_path); *dot;
         dot = live_collection_path_boundary(dot + 1)) boundaries[boundary_count++] = dot;
    while (boundary_count) {
        char *dot = boundaries[--boundary_count];
        *dot = '\0';
        module = vpi_handle_by_name(module_path, NULL);
        if (module && vpi_get(vpiType, module) == vpiModule) break;
        if (module) vpi_free_object(module);
        module = NULL;
    }
    if (!module) return 0;
    struct LiveCollectionScope *scope = NULL;
    for (size_t i = 0; i < sizeof(collection_scopes) / sizeof(*collection_scopes); ++i) {
        struct LiveCollectionScope *entry = &collection_scopes[i];
        if (!strcmp(entry->path, module_path)) {
            scope = entry;
            break;
        }
        if (!scope && !*entry->path) scope = entry;
    }
    if (watch && scope) {
        watch->reference = reference;
        if (pin) {
            const char saved = *boundary;
            *boundary = '\0';
            vpiHandle element;
            vpiHandle handle = live_collection_handle(path, 1, &element);
            watch->pinned = handle ? vpi_handle(vpiClassObj, handle) : NULL;
            if (reference && !saved) read_live_class_reference(handle, watch->pinned_reference);
            if (handle && handle != element) vpi_free_object(handle);
            if (element) vpi_free_object(element);
            *boundary = saved;
            if (!watch->pinned) {
                vpi_free_object(module);
                return 0;
            }
            watch->member_offset = (size_t)(boundary - path);
        }
        if (!*scope->path) {
            scope->unavailable = 0;
            strcpy(scope->path, module_path);
            watch_live_collection_scope(module, scope);
        }
        watch->scope = scope;
        strcpy(watch->path, path);
        strcpy(watch->tag, tag);
        watch_live_collection_classes(watch);
        watch_external_collection_writes(scope, scope->path, watch->path);
        if (watch->pinned) {
            vpiHandle actual_class = vpi_handle(vpiClassDefn, watch->pinned);
            size_t remaining = LIVE_COLLECTION_SCAN_LIMIT;
            watch_live_aliases(NULL, watch, actual_class, &remaining);
            if (!remaining) ++scope->unavailable;
            if (actual_class) vpi_free_object(actual_class);
        }
        if (scope->count) {
            ++scope->active;
            read_live_collection_watch(watch, watch->previous);
            vpi_printf("WW_COLLECTION_WATCH %s %zu %u %s\n",
                       scope->path, scope->count, scope->unavailable, watch->previous);
        } else {
            if (watch->pinned) vpi_free_object(watch->pinned);
            watch->pinned = NULL;
            watch->scope = NULL;
        }
    }
    vpi_free_object(module);
    return 0;
}

static PLI_INT32 remove_live_collection_watch(PLI_BYTE8 *user) {
    (void)user;
    char path[513], tag[160];
    if (!read_live_probe_args(path, tag)) return 0;
    for (size_t i = 0; i < sizeof(collection_watches) / sizeof(*collection_watches); ++i) {
        struct LiveCollectionWatch *watch = &collection_watches[i];
        if (watch->scope && !strcmp(watch->tag, tag)) {
            struct LiveCollectionScope *scope = watch->scope;
            watch->scope = NULL;
            if (watch->pinned) vpi_free_object(watch->pinned);
            watch->pinned = NULL;
            if (!--scope->active && scope->end_slot) {
                vpi_remove_cb(scope->end_slot);
                scope->end_slot = NULL;
            }
            break;
        }
    }
    return 0;
}
#endif

void wave_workbench_pli_sample_collections(void) {
#if defined(vpiArrayType) && defined(vpiAssocArray) && defined(vpiClassVar)
    for (size_t i = 0; i < sizeof(collection_scopes) / sizeof(*collection_scopes); ++i)
        if (collection_scopes[i].active) sample_live_collections(&collection_scopes[i]);
#endif
}

static PLI_INT32 read_live_collection_member(PLI_BYTE8 *user) {
    (void)user;
    char path[513], tag[160], token[16390] = "?";
    if (!read_live_probe_args(path, tag)) return 0;
    const int object_listing = !strcmp(tag, "WW_VCS_OBJECT_MEMBERS");
    const int listing = object_listing || !strcmp(tag, "WW_VCS_ASSOC_MEMBERS");
#if defined(vpiArrayType) && defined(vpiAssocArray) && defined(vpiClassVar)
    get_live_collection_value(path, token, listing, object_listing);
#endif
    if (!listing) vpi_printf("%s %s\n", tag, token);
    return 0;
}

void wave_workbench_register_vpi(void) {
    s_vpi_systf_data real = {
        .type = vpiSysTask, .tfname = "$wave_workbench_read_real", .calltf = read_live_real,
    };
    vpi_register_systf(&real);
    s_vpi_systf_data keys = {
        .type = vpiSysTask, .tfname = "$wave_workbench_collection_keys", .calltf = list_live_collection_keys,
    };
    vpi_register_systf(&keys);
    s_vpi_systf_data member = {
        .type = vpiSysTask, .tfname = "$wave_workbench_collection_member", .calltf = read_live_collection_member,
    };
    vpi_register_systf(&member);
#if defined(vpiArrayType) && defined(vpiAssocArray) && defined(vpiClassVar)
    s_vpi_systf_data watch = {
        .type = vpiSysTask, .tfname = "$wave_workbench_collection_watch", .calltf = add_live_collection_watch,
    };
    vpi_register_systf(&watch);
    watch.tfname = "$wave_workbench_collection_pin";
    watch.user_data = (PLI_BYTE8 *)"pin";
    vpi_register_systf(&watch);
    watch.tfname = "$wave_workbench_collection_watch_reference";
    watch.user_data = (PLI_BYTE8 *)"reference";
    vpi_register_systf(&watch);
    watch.tfname = "$wave_workbench_collection_pin_reference";
    watch.user_data = (PLI_BYTE8 *)"pin_reference";
    vpi_register_systf(&watch);
    watch.tfname = "$wave_workbench_collection_unwatch";
    watch.user_data = NULL;
    watch.calltf = remove_live_collection_watch;
    vpi_register_systf(&watch);
#endif
    s_cb_data start = { .reason = cbStartOfSimulation, .cb_rtn = on_start };
    vpi_register_cb(&start);
}
