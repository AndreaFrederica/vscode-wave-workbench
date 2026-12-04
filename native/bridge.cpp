// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Small original C ABI adapter. Synopsys headers/libraries stay in VERDI_HOME.
#include "ffrAPI.h"
#include <cstdint>
#include <string>
#include <vector>
#include <cstdlib>
#include <exception>
#include <cmath>
#include <cstring>
#include <iomanip>
#include <limits>
#include <locale>
#include <sstream>
#include <unordered_set>
using SigCB = void (*)(void*, uint32_t, const char*, const char*, uint32_t, int, int,
                       bool, const char* const*, size_t);
using EventCB = int (*)(void*, uint64_t, const char*, int64_t);
struct Reader {
    ffrObject* obj = nullptr;
    SigCB cb; void* user;
    std::vector<std::pair<std::string, int>> scopes;
    std::vector<std::pair<std::string, bool>> aggregates;
    size_t partial_aggregates = 0;
    std::unordered_set<uint32_t> vhdl_logic;
    ~Reader() { if (obj) obj->ffrClose(); }
};
static std::string scope_path(const Reader& reader) {
    std::string path;
    for (const auto& scope : reader.scopes) {
        if (!path.empty()) path += ".";
        path += scope.first;
    }
    return path;
}
static void begin_aggregate(Reader& reader, const char* name, bool partial, bool vhdl) {
    reader.aggregates.emplace_back(vhdl && !partial ? scope_path(reader) + "." + name : "", partial);
    if (partial) ++reader.partial_aggregates;
}
static void end_aggregate(Reader& reader) {
    if (reader.aggregates.empty()) return;
    if (reader.aggregates.back().second) --reader.partial_aggregates;
    reader.aggregates.pop_back();
}
static bool_T tree(fsdbTreeCBType type, void* user, void* data) {
    auto* r = static_cast<Reader*>(user);
    if (type == FSDB_TREE_CBT_SCOPE) {
        auto* scope = static_cast<fsdbTreeCBDataScope*>(data);
        int language = r->scopes.empty() ? 0 : r->scopes.back().second;
        if (scope->type >= FSDB_ST_VHDL_ARCHITECTURE && scope->type <= FSDB_ST_VHDL_GENERATE)
            language = 2;
        else if (scope->type <= FSDB_ST_VCD_GENERATE ||
                 (scope->type >= FSDB_ST_SV_INTERFACE && scope->type <= FSDB_ST_SV_MODPORT_PORT) ||
                 (scope->type >= FSDB_ST_SV_COMPUTATION_UNIT && scope->type <= FSDB_ST_SV_VERIFICATION_ROOT))
            language = 1;
        r->scopes.emplace_back(scope->name, language);
    }
    // Struct members use leaf names in the SDK. Retain their containing
    // struct so members with the same name in one module remain distinct.
    else if (type == FSDB_TREE_CBT_STRUCT_BEGIN)
        r->scopes.emplace_back(static_cast<fsdbTreeCBDataStructBegin*>(data)->name,
                               r->scopes.empty() ? 0 : r->scopes.back().second);
    else if (type == FSDB_TREE_CBT_RECORD_BEGIN) {
        auto* record = static_cast<fsdbTreeCBDataRecordBegin*>(data);
        begin_aggregate(*r, record->name, record->is_partial_dumped, true);
        r->scopes.emplace_back(record->name, 2);
    }
    else if (type == FSDB_TREE_CBT_ARRAY_BEGIN) {
        auto* array = static_cast<fsdbTreeCBDataArrayBegin*>(data);
        const bool vhdl = !r->scopes.empty() && r->scopes.back().second == 2;
        begin_aggregate(*r, array->name, vhdl && array->is_partial_dumped, vhdl);
    }
    else if (type == FSDB_TREE_CBT_ARRAY_END) end_aggregate(*r);
    else if (type == FSDB_TREE_CBT_UPSCOPE || type == FSDB_TREE_CBT_STRUCT_END ||
             type == FSDB_TREE_CBT_RECORD_END) {
        if (!r->scopes.empty()) r->scopes.pop_back();
        if (type == FSDB_TREE_CBT_RECORD_END) end_aggregate(*r);
    }
    else if (type == FSDB_TREE_CBT_VAR) {
        auto* v = static_cast<fsdbTreeCBDataVar*>(data);
        const auto scope = scope_path(*r);
        uint32_t width = std::abs(v->lbitnum - v->rbitnum) + 1;
        const bool real = v->type == FSDB_VT_VCD_REAL &&
            (v->bytes_per_bit == FSDB_BYTES_PER_BIT_4B || v->bytes_per_bit == FSDB_BYTES_PER_BIT_8B);
        const bool digital = v->bytes_per_bit == FSDB_BYTES_PER_BIT_1B && width <= 65536;
        const bool object_reference = v->type == FSDB_VT_STRING && v->is_class_in_obj != 0;
        const int language = v->type >= FSDB_VT_VHDL_SIGNAL && v->type <= FSDB_VT_VHDL_MEMORY_RANGE
            ? 2 : r->scopes.empty() ? 0 : r->scopes.back().second;
        const bool std_logic = digital && v->dtidcode >= FSDB_DT_VHDL_STD_ULOGIC &&
            v->dtidcode <= FSDB_DT_VHDL_STD_LOGIC_VECTOR;
        if (std_logic) r->vhdl_logic.insert(v->u.idcode);
        std::vector<const char*> aggregates;
        if (language == 2 && !r->partial_aggregates) {
            for (const auto& path : r->aggregates)
                if (!path.first.empty()) aggregates.push_back(path.first.c_str());
        }
        r->cb(r->user, v->u.idcode, scope.c_str(), v->name, width,
              object_reference ? -1 : real ? 2 : digital ? 1 : 0, language,
              std_logic, aggregates.data(), aggregates.size());
    }
    return 1;
}
extern "C" {
void* wave_open(const char* path, SigCB cb, void* user) {
    try {
        auto* r = new Reader(); r->cb = cb; r->user = user;
        r->obj = ffrObject::ffrOpen3(const_cast<char*>(path));
        if (!r->obj) { delete r; return nullptr; }
        r->obj->ffrSetTreeCBFunc(tree, r);
        if (r->obj->ffrReadScopeVarTree() != FSDB_RC_SUCCESS) { delete r; return nullptr; }
        return r;
    } catch (...) { return nullptr; }
}
void wave_close(void* ptr) { delete static_cast<Reader*>(ptr); }
const char* wave_scale(void* ptr) { return static_cast<Reader*>(ptr)->obj->ffrGetScaleUnit(); }
int wave_has_sequence(void* ptr) { return static_cast<Reader*>(ptr)->obj->ffrIsThereSeqNum(); }
uint64_t wave_bound(void* ptr, int maximum) {
    fsdbTag64 t = {};
    auto* o = static_cast<Reader*>(ptr)->obj;
    if (maximum) o->ffrGetMaxFsdbTag64(&t); else o->ffrGetMinFsdbTag64(&t);
    return (uint64_t(t.H) << 32) | t.L;
}
// Only requested signals are loaded. SDK view-window support varies by FSDB version;
// traversal always seeks to start and stops at end even when SDK loads extra blocks.
int wave_is_vhdl_logic(void* ptr, uint32_t id) {
    return static_cast<Reader*>(ptr)->vhdl_logic.count(id) != 0;
}
int wave_query(void* ptr, uint32_t id, uint64_t start, uint64_t end, int ordered,
               int include_sequence, int raw_logic, EventCB cb, void* user) {
    const auto* reader = static_cast<Reader*>(ptr);
    auto* o = reader->obj;
    const bool vhdl_logic = reader->vhdl_logic.count(id) != 0;
    int result = 0;
    try {
        o->ffrUnloadSignals(); o->ffrResetSignalList();
        o->ffrAddToSignalList(id);
        fsdbXTag a = {}, b = {};
        // A seek to an exact tag positions the handle on its last change.
        // Include the previous tick to retain both the carry-in and all
        // changes on the requested window boundary.
        const uint64_t seek = ordered && start > 0 ? start - 1 : start;
        a.hltag.H = seek >> 32; a.hltag.L = seek;
        b.hltag.H = end >> 32; b.hltag.L = end;
        o->ffrSetShowGlitchStartXtag(ordered != 0, a);
        o->ffrSetShowGlitchEndXtag(ordered != 0, b);
        if (o->ffrIsViewWindowSet()) o->ffrResetViewWindow(&a, &b);
        else o->ffrSetViewWindow(&a, &b);
        if (o->ffrLoadSignals() != FSDB_RC_SUCCESS) return -1;
        auto h = o->ffrCreateVCTraverseHandle(id);
        if (!h) return -1;
        const auto bytes = h->ffrGetBytesPerBit();
        const bool real = h->ffrGetVarType() == FSDB_VT_VCD_REAL &&
            (bytes == FSDB_BYTES_PER_BIT_4B || bytes == FSDB_BYTES_PER_BIT_8B);
        if (!real && (bytes != FSDB_BYTES_PER_BIT_1B || h->ffrGetBitSize() > 65536)) {
            h->ffrFree(); o->ffrUnloadSignals(); return -2;
        }
        fsdbTag64 t = {}; t.H = seek >> 32; t.L = seek;
        const bool positioned = h->ffrHasIncoreVC() &&
            (ordered && start == 0 ? h->ffrGotoTheFirstVC() : h->ffrGotoXTag(&t)) == FSDB_RC_SUCCESS;
        if (positioned) {
            // On a view-window boundary, GetXTag can expose a carry-in
            // sample at the window start. GotoXTag returns its original tag.
            const uint64_t seek_time = (uint64_t(t.H) << 32) | t.L;
            bool first = true;
            do {
                byte_T* raw = nullptr;
                if (h->ffrGetXTag(&t) != FSDB_RC_SUCCESS || h->ffrGetVC(&raw) != FSDB_RC_SUCCESS || !raw) { result = -1; break; }
                uint64_t time = (uint64_t(t.H) << 32) | t.L;
                if (first && time == seek && seek_time < seek) time = seek_time;
                first = false;
                if (time > end) break;
                fsdbSeqNum sequence = 0;
                const int64_t order = include_sequence && h->ffrGetSeqNum(&sequence) == FSDB_RC_SUCCESS
                    ? static_cast<int64_t>(sequence) : -1;
                if (real) {
                    double number;
                    if (bytes == FSDB_BYTES_PER_BIT_4B) {
                        float sample;
                        std::memcpy(&sample, raw, sizeof(sample));
                        number = sample;
                    } else {
                        std::memcpy(&number, raw, sizeof(number));
                    }
                    std::ostringstream text;
                    text.imbue(std::locale::classic());
                    text << std::setprecision(std::numeric_limits<double>::max_digits10) << number;
                    if (!cb(user, time, text.str().c_str(), order)) { result = 1; break; }
                    continue;
                }
                std::string value(h->ffrGetBitSize(), 'x');
                for (size_t i = 0; i < value.size(); ++i) {
                    if (vhdl_logic) {
                        constexpr char states[] = "UX01ZWLH-";
                        constexpr char projected[] = "xx01zx01x";
                        if (raw[i] < sizeof(states) - 1) value[i] = raw_logic ? states[raw[i]] : projected[raw[i]];
                    } else {
                        switch(raw[i]) { case FSDB_BT_VCD_0: value[i]='0'; break; case FSDB_BT_VCD_1: value[i]='1'; break; case FSDB_BT_VCD_Z: value[i]='z'; break; default: break; }
                    }
                }
                if (!cb(user, time, value.c_str(), order)) { result = 1; break; }
            } while (h->ffrGotoNextVC() == FSDB_RC_SUCCESS);
        }
        h->ffrFree(); o->ffrUnloadSignals();
    } catch (...) { result = -1; }
    return result;
}
}
