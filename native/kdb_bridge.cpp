// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Optional NPI loader. No proprietary headers or libraries are redistributed.
#include "npi.h"
#include "npi_hdl.h"
#include "npi_fsdb.h"
#include "npi_fsdb_trans.h"
#include <algorithm>
#include <cerrno>
#include <cctype>
#include <dlfcn.h>
#include <cstdio>
#include <cstdlib>
#include <iomanip>
#include <limits>
#include <locale>
#include <sstream>
#include <string>
#include <vector>
#include <cstring>
#include <memory>
#include <unistd.h>
#include <unordered_map>
#include <set>
static void* lib = nullptr;
static bool initialized = false;
static unsigned fsdb_api_users = 0;
static std::string error_text;
static decltype(&npi_init) init_api;
static decltype(&npi_end) end_api;
static decltype(&npi_load_design) load_api;
static decltype(&npi_handle_by_name) by_name;
static decltype(&npi_get_str) get_str;
static decltype(&npi_get) get_int;
static decltype(&npi_get_value) get_value;
static decltype(&npi_handle) handle_api;
static decltype(&npi_iterate) iterate_api;
static decltype(&npi_scan) scan_api;
static decltype(&npi_release_handle) release_api;
// These are Itanium C++ ABI symbols exported by the installed NPI SDK (Linux).
// decltype uses SDK declarations to check the function pointer signatures.
template<class T> static bool bind(T& function, const char* symbol) {
    function = reinterpret_cast<T>(dlsym(lib,symbol));
    if (!function) { error_text = std::string("NPI symbol unavailable: ") + symbol; return false; }
    return true;
}
struct AliasSource {
    const char* file;
    int line;
    int width;
    int two_state;
};
struct ParameterValue {
    const char* bits;
    bool is_signed;
};
using LocationCB = void (*)(void*, const char*, const char*, const char*, int,
                            const char*, const char*, int, const char*, const int*,
                            const AliasSource*, const ParameterValue*);
using PortLinkCB = void (*)(void*, const char*, const char*, const int*, const char*, const char*, const int*, const char*, int, int, int);
using PortDeclarationCB = void (*)(void*, const char*, const char*, const char*);
using PortGapCB = void (*)(void*, const char*, const char*, bool);
struct PortOperand { const char* instance; const char* signal; };
using PortExpressionCB = void (*)(void*, const char*, const char*, const char*, int,
                                  int, int, const PortOperand*, size_t, bool, const char*, bool);
static std::string property(int prop, npiHandle h) { const char* s=get_str(prop,h); return s?s:""; }
static bool design_type(int type) { return type==npiModule || type==npiModuleArray || type==npiProgram || type==npiProgramArray; }
static bool generated_type(int type) { return type==npiGenScope; }
static bool definition_owner(npiHandle handle) {
    int type = get_int(npiType, handle);
    return type == npiModule || type == npiInterface;
}
// Hierarchy browsing must not fetch source locations: NPI may lazily load an
// entire compilation unit for npiFile/npiDefFile. Resolve those only on demand.
static void emit_summary(npiHandle h, LocationCB cb, void* user) {
    auto fullname=property(npiFullName,h),kind=property(npiType,h);
    int type=get_int(npiType,h);
    auto module=(design_type(type)||type==npiInterface||type==npiInterfaceArray)?property(npiDefName,h):"";
    cb(user,fullname.c_str(),kind.c_str(),"",0,module.c_str(),"",0,fullname.c_str(),nullptr,nullptr,nullptr);
}
static bool contains_design(npiHandle scope,int depth=0) {
    if(depth>128)return false;
    auto iterator=iterate_api(npiInternalScope,scope);if(!iterator)return false;
    while(auto h=scan_api(iterator)) {
        int type=get_int(npiType,h);
        bool found=design_type(type)||(generated_type(type)&&contains_design(h,depth+1));
        release_api(h);if(found){release_api(iterator);return true;}
    }
    return false;
}
static std::string integral_parameter_bits(npiHandle handle, bool& is_signed) {
    if (!get_value || get_int(npiType, handle) != npiParameter) return {};
    switch (get_int(npiConstType, handle)) {
    case npiDecConst:
    case npiBinaryConst:
    case npiOctConst:
    case npiHexConst:
    case npiIntConst:
    case npiTimeConst:
        break;
    default:
        return {};
    }
    const int width = get_int(npiSize, handle);
    const int signedness = get_int(npiSigned, handle);
    if (width < 1 || width > 4096 || (signedness != 0 && signedness != 1)) return {};

    npiValue value = {};
    value.format = npiBinStrVal;
    // false reads the elaborated value, including instance overrides.
    if (get_value(handle, value, false) != 1 ||
        value.format != npiBinStrVal || !value.value.str) return {};
    std::string bits(value.value.str);
    if (bits.size() != static_cast<size_t>(width) ||
        bits.find_first_not_of("01xzXZ") != std::string::npos) return {};
    std::replace(bits.begin(), bits.end(), 'X', 'x');
    std::replace(bits.begin(), bits.end(), 'Z', 'z');
    is_signed = signedness == 1;
    return bits;
}

static void emit(npiHandle h, LocationCB cb, void* user, const int* range = nullptr,
                 const AliasSource* alias = nullptr) {
    std::string fullname=property(npiFullName,h),kind=property(npiType,h),file=property(npiFile,h);
    int line=get_int(npiLineNo,h);
    npiHandle scope=definition_owner(h)?h:handle_api(npiScope,h);
    std::string generated_instance;
    if (scope && scope != h && generated_type(get_int(npiType, scope)) &&
        !generated_type(get_int(npiType, h))) {
        auto owner = property(npiFullName, scope);
        if (!owner.empty() && fullname.compare(0, owner.size() + 1, owner + ".") == 0)
            generated_instance = owner;
    }
    for(int depth=0;scope && !definition_owner(scope) && depth<64;++depth){
        auto parent=handle_api(npiScope,scope);release_api(scope);scope=parent;
    }
    std::string module=scope?property(npiDefName,scope):"";
    std::string definition=scope?property(npiDefFile,scope):"";
    int defline=scope?get_int(npiDefLineNo,scope):0;
    std::string instance=generated_instance.empty()
        ? (scope ? property(npiFullName,scope) : "") : generated_instance;
    bool is_signed = false;
    const auto bits = integral_parameter_bits(h, is_signed);
    const ParameterValue parameter = {bits.c_str(), is_signed};
    cb(user,fullname.c_str(),kind.c_str(),file.c_str(),line,module.c_str(),definition.c_str(),defline,instance.c_str(),range,alias,
       bits.empty() ? nullptr : &parameter);
    if(scope && scope!=h)release_api(scope);
}
static bool fixed_index_value(npiHandle bound, int& index, unsigned depth) {
    if (!get_value || depth > 8) return false;
    const int type = get_int(npiType, bound);
    if (type == npiParameter) {
        bool is_signed = false;
        const auto bits = integral_parameter_bits(bound, is_signed);
        if (bits.empty() || bits.size() > 32 || bits.find_first_not_of("01") != std::string::npos)
            return false;
        auto value = std::strtoll(bits.c_str(), nullptr, 2);
        if (is_signed && bits.front() == '1') value -= 1LL << bits.size();
        if (value > std::numeric_limits<int>::max()) return false;
        index = static_cast<int>(value);
        return true;
    }
    if (get_int(npiSize, bound) != 32) return false;
    if (type == npiConstant && get_int(npiConstType, bound) == npiIntConst) {
        npiValue value = {};
        value.format = npiIntVal;
        if (get_value(bound, value, false) != 1) return false;
        index = value.value.integer;
        return true;
    }
    if (type != npiOperation || get_int(npiSigned, bound) != 1) return false;
    // The aggregate NPI value can reflect a default parameter even when its
    // operands refer to an overridden interface instance. Evaluate only the
    // supported, same-size signed offsets from the elaborated operands.
    const int op = get_int(npiOpType, bound);
    if (op != npiAddOp && op != npiSubOp) return false;
    auto operands = iterate_api(npiOperand, bound);
    if (!operands) return false;
    int values[2] = {};
    unsigned count = 0;
    while (auto operand = scan_api(operands)) {
        const bool known = count < 2 && get_int(npiSize, operand) == 32 &&
            get_int(npiSigned, operand) == 1 && fixed_index_value(operand, values[count], depth + 1);
        release_api(operand);
        if (!known) {
            release_api(operands);
            return false;
        }
        ++count;
    }
    if (count != 2) return false;
    const long long offset = values[1];
    const auto value = values[0] + (op == npiAddOp ? offset : -offset);
    if (value < std::numeric_limits<int>::min() || value > std::numeric_limits<int>::max()) return false;
    index = static_cast<int>(value);
    return true;
}

static bool fixed_index(npiHandle expression, int relation, int& index) {
    auto bound = handle_api(relation, expression);
    if (!bound) return false;
    const bool known = fixed_index_value(bound, index, 0);
    release_api(bound);
    return known;
}

static bool named_bit_index(const std::string& name, const std::string& prefix, int& index) {
    if (name.compare(0, prefix.size(), prefix) != 0 || name.size() <= prefix.size() + 1)
        return false;
    const char* digits = name.c_str() + prefix.size();
    char* end = nullptr;
    const long value = std::strtol(digits, &end, 10);
    if (end == digits || end != name.c_str() + name.size() - 1 || *end != ']' ||
        value < std::numeric_limits<int>::min() || value > std::numeric_limits<int>::max())
        return false;
    index = static_cast<int>(value);
    return true;
}

static bool packed_port_range(npiHandle signal, int width, int& left, int& right);

static bool indexed_modport_range(npiHandle expression, npiHandle parent, int (&range)[2]) {
    int base, width, left, right;
    const int direction = get_int(npiIndexedPartSelectType, expression);
    const int size = get_int(npiSize, parent);
    if ((direction != npiPosIndexed && direction != npiNegIndexed) ||
        !fixed_index(expression, npiBaseExpr, base) ||
        !fixed_index(expression, npiWidthExpr, width) ||
        width < 1 || width != get_int(npiSize, expression) || size <= 1 ||
        !packed_port_range(parent, size, left, right)) return false;
    const long long low = direction == npiPosIndexed ? base : base - (width - 1LL);
    const long long high = low + width - 1;
    if (low < std::min(left, right) || high > std::max(left, right)) return false;
    range[0] = static_cast<int>(left < right ? low : high);
    range[1] = static_cast<int>(left < right ? high : low);
    return true;
}

static npiHandle fixed_selection(npiHandle expression, int (&range)[2], bool modport = false) {
    const int kind = get_int(npiType, expression);
    if (kind != npiPartSelect && kind != npiNetBit && kind != npiRegBit &&
        kind != npiBitSelect && !(modport && kind == npiIndexedPartSelect)) return nullptr;
    auto parent = handle_api(npiParent, expression);
    if (!parent) return nullptr;
    bool known = false;
    if (kind == npiIndexedPartSelect) {
        known = indexed_modport_range(expression, parent, range);
    } else if (kind == npiPartSelect) {
        known = fixed_index(expression, npiLeftRange, range[0]) &&
            fixed_index(expression, npiRightRange, range[1]) &&
            std::abs(static_cast<long long>(range[0]) - range[1]) + 1 == get_int(npiSize, expression);
    } else {
        const auto prefix = property(npiFullName, parent) + "[";
        known = kind == npiBitSelect
            ? fixed_index(expression, npiIndex, range[0])
            : named_bit_index(property(npiFullName, expression), prefix, range[0]);
#ifdef npiElabFullName
        // NPI keeps the original expression in FullName and resolves constant
        // indices in ElabFullName using the current instance's parameters.
        if (!known)
            known = named_bit_index(property(npiElabFullName, expression), prefix, range[0]);
#endif
        range[1] = range[0];
    }
    if (known) return parent;
    release_api(parent);
    return nullptr;
}

static bool interface_storage(npiHandle member) {
    auto scope = handle_api(npiScope, member);
    const auto name = property(npiName, member);
    const bool valid = scope && get_int(npiType, scope) == npiInterface && !name.empty() &&
        property(npiFullName, member) == property(npiFullName, scope) + "." + name;
    if (scope) release_api(scope);
    return valid;
}

static bool is_concat(npiHandle expression) {
    return get_int(npiType, expression) == npiOperation &&
        get_int(npiOpType, expression) == npiConcatOp;
}

struct ModportPart {
    npiHandle member;
    bool selected;
    int range[2];
    int width;
};

static void release_parts(std::vector<ModportPart>& parts) {
    for (const auto& part : parts) release_api(part.member);
    parts.clear();
}

static bool append_modport_parts(npiHandle expression, unsigned depth,
                                 std::vector<ModportPart>& parts) {
    if (depth >= 32 || parts.size() >= 64) return false;
    auto iterator = iterate_api(npiOperand, expression);
    if (!iterator) return false;
    int total = 0;
    const int width = get_int(npiSize, expression);
    while (auto operand = scan_api(iterator)) {
        const int operand_width = get_int(npiSize, operand);
        if (parts.size() == 64 || operand_width < 1 || operand_width > width - total) {
            release_api(operand);
            release_api(iterator);
            return false;
        }
        total += operand_width;
        if (is_concat(operand)) {
            const bool valid = append_modport_parts(operand, depth + 1, parts);
            release_api(operand);
            if (!valid) {
                release_api(iterator);
                return false;
            }
            continue;
        }
        ModportPart part = {};
        part.member = fixed_selection(operand, part.range, true);
        part.selected = part.member != nullptr;
        part.width = operand_width;
        if (part.selected) release_api(operand);
        else part.member = operand;
        const int kind = get_int(npiType, part.member);
        if ((kind != npiNet && kind != npiReg && kind != npiBitVar &&
             kind != npiIntegerVar && kind != npiIntVar) ||
            !interface_storage(part.member)) {
            release_api(part.member);
            release_api(iterator);
            return false;
        }
        parts.push_back(part);
    }
    return total == width && total > 0;
}

static std::vector<ModportPart> modport_concat(npiHandle expression) {
    std::vector<ModportPart> parts;
    const int width = get_int(npiSize, expression);
    if (width < 1 || width > 4096) return parts;
    if (!append_modport_parts(expression, 0, parts) || parts.size() < 2)
        release_parts(parts);
    return parts;
}

static npiHandle modport_port_by_name(const char* fullname) {
    const auto separator = std::strrchr(fullname, '.');
    if (!separator || !separator[1]) return nullptr;
    const std::string scope_name(fullname, separator);
    auto scope = by_name(scope_name.c_str(), nullptr);
    if (!scope) return nullptr;
    const int kind = get_int(npiType, scope);
    auto modport = kind == npiRefObj ? handle_api(npiActual, scope) : scope;
    npiHandle match = nullptr;
    if (modport && get_int(npiType, modport) == npiModport) {
        if (auto ports = iterate_api(npiMpPort, modport)) {
            while (auto port = scan_api(ports)) {
                if (property(npiName, port) != separator + 1) {
                    release_api(port);
                    continue;
                }
                if (match) {
                    release_api(port);
                    release_api(match);
                    release_api(ports);
                    match = nullptr;
                    break;
                }
                match = port;
            }
        }
    }
    if (modport && modport != scope) release_api(modport);
    release_api(scope);
    return match;
}
struct InstanceSummary { std::string fullname,kind,module; };
static std::unordered_map<std::string,std::vector<InstanceSummary>> instances;
static bool instances_indexed=false;
static void index_instances(npiHandle scope,int depth=0) {
    if(depth>256)return;
    auto it=iterate_api(scope?npiInternalScope:npiInstance,scope);if(!it)return;
    while(auto h=scan_api(it)) {
        int type=get_int(npiType,h);
        bool instance=design_type(type)||type==npiInterface||type==npiInterfaceArray;
        if(instance){auto module=property(npiDefName,h);instances[module].push_back({property(npiFullName,h),property(npiType,h),module});}
        if(instance||generated_type(type))index_instances(h,depth+1);
        release_api(h);
    }
}

struct PortEndpoint {
    std::string instance, signal;
    int range[2];
    bool selected, unresolved;
};

static PortEndpoint port_storage(npiHandle object) {
    auto signal = property(npiName, object);
    auto fullname = property(npiFullName, object);
    auto scope = handle_api(npiScope, object);
    std::string instance;
    if (scope) {
        const int kind = get_int(npiType, scope);
        if (kind == npiModule || generated_type(kind)) instance = property(npiFullName, scope);
        release_api(scope);
    }
    if (signal.empty() || instance.empty() || fullname != instance + "." + signal) return {};
    return {instance, signal, {0, 0}, false, false};
}

static PortEndpoint port_endpoint(npiHandle object) {
    const int kind = get_int(npiType, object);
    if (kind != npiNetBit && kind != npiRegBit && kind != npiBitSelect &&
        kind != npiPartSelect && kind != npiIndexedPartSelect)
        return port_storage(object);

    int range[2] = {};
    auto storage = fixed_selection(object, range);
    const bool known = storage &&
        std::abs(static_cast<long long>(range[0]) - range[1]) + 1 == get_int(npiSize, object);
    if (!storage) storage = handle_api(npiParent, object);
    if (!storage) return {};
    auto endpoint = port_storage(storage);
    release_api(storage);
    endpoint.selected = known;
    endpoint.unresolved = !known;
    endpoint.range[0] = range[0];
    endpoint.range[1] = range[1];
    return endpoint;
}

static bool port_expression_operands(npiHandle expression,
                                     std::set<std::pair<std::string, std::string>>& operands,
                                     unsigned depth, unsigned& remaining, bool& complete) {
    if (depth == 16 || remaining == 0) return false;
    --remaining;
    const int kind = get_int(npiType, expression);
    if (kind == npiConstant || kind == npiParameter) return true;
    if (kind != npiOperation) {
        auto endpoint = port_endpoint(expression);
        if (endpoint.instance.empty()) return false;
        complete &= !endpoint.unresolved;
        operands.emplace(std::move(endpoint.instance), std::move(endpoint.signal));
        return true;
    }

    const int op = get_int(npiOpType, expression);
    auto iterator = iterate_api(npiOperand, expression);
    if (!iterator) return false;
    // A zero repetition has no signal operands even when its body names one.
    if (op == npiMultiConcatOp && get_int(npiSize, expression) == 0) {
        auto count = scan_api(iterator);
        npiValue value = {};
        value.format = npiIntVal;
        const bool empty = count && get_value && get_int(npiType, count) == npiConstant &&
            get_int(npiSize, count) == 32 && get_value(count, value, false) == 1 &&
            value.value.integer == 0;
        if (count) release_api(count);
        release_api(iterator);
        return empty;
    }
    bool has_operand = false;
    while (auto operand = scan_api(iterator)) {
        has_operand = true;
        const bool valid = port_expression_operands(operand, operands, depth + 1, remaining, complete);
        release_api(operand);
        if (!valid) {
            release_api(iterator);
            return false;
        }
    }
    return has_operand;
}

static void emit_input_expression(npiHandle actual, const PortEndpoint& formal,
                                  const std::string& file, int line, int from_width, int to_width,
                                  PortExpressionCB callback, PortGapCB gap, void* user) {
    if (formal.instance.empty() || formal.selected || formal.unresolved) return;
    if (get_int(npiType, actual) == npiConstant) {
        npiValue value = {};
        value.format = npiBinStrVal;
        const int sign = get_int(npiSigned, actual);
        if (!file.empty() && line > 0 && from_width > 0 && from_width <= 4096 &&
            to_width > 0 && (sign == 0 || sign == 1) && get_value &&
            get_value(actual, value, false) == 1 && value.value.str) {
            const std::string bits = value.value.str;
            if (bits.size() == static_cast<size_t>(from_width) &&
                bits.find_first_not_of("01xzXZ") == std::string::npos) {
                callback(user, formal.instance.c_str(), formal.signal.c_str(), file.c_str(), line,
                         from_width, to_width, nullptr, 0, true, bits.c_str(), sign == 1);
                return;
            }
        }
        gap(user, formal.instance.c_str(), formal.signal.c_str(), true);
        return;
    }
    std::set<std::pair<std::string, std::string>> signals;
    unsigned remaining = 64;
    bool complete = true;
    const bool known = port_expression_operands(actual, signals, 0, remaining, complete);
    if (!known || file.empty() || line <= 0 || from_width <= 0 || to_width <= 0 || signals.empty()) {
        for (const auto& signal : signals)
            gap(user, signal.first.c_str(), signal.second.c_str(), false);
        gap(user, formal.instance.c_str(), formal.signal.c_str(), true);
        return;
    }
    std::vector<PortOperand> operands;
    operands.reserve(signals.size());
    for (const auto& signal : signals)
        operands.push_back({signal.first.c_str(), signal.second.c_str()});
    callback(user, formal.instance.c_str(), formal.signal.c_str(), file.c_str(), line,
             from_width, to_width, operands.data(), operands.size(), complete, nullptr, false);
}

static void emit_port_connection(const PortEndpoint& from, const PortEndpoint& to,
                                 const std::string& file, int line, int common_width,
                                 PortLinkCB link, PortGapCB gap, void* user) {
    const bool bound = !from.instance.empty() && !to.instance.empty() &&
        from.instance != to.instance && !file.empty() && line > 0;
    if (bound && from.unresolved && !to.unresolved && !to.selected && common_width > 0) {
        link(user, from.instance.c_str(), from.signal.c_str(), nullptr,
             to.instance.c_str(), to.signal.c_str(), nullptr, file.c_str(), line, common_width, 0);
        return;
    }
    if (from.unresolved || to.unresolved ||
        ((from.selected || to.selected) && common_width <= 0)) {
        if (!from.instance.empty())
            gap(user, from.instance.c_str(), from.signal.c_str(), false);
        if (!to.instance.empty())
            gap(user, to.instance.c_str(), to.signal.c_str(), true);
    } else if (bound) {
        link(user, from.instance.c_str(), from.signal.c_str(), from.selected ? from.range : nullptr,
             to.instance.c_str(), to.signal.c_str(), to.selected ? to.range : nullptr,
             file.c_str(), line, 0, 0);
    }
}

struct OutputPortPart {
    PortEndpoint endpoint;
    int width;
    int left;
    int right;
    bool range_known;
};

static bool packed_port_range(npiHandle signal, int width, int& left, int& right) {
    if (width == 1) return true;
    auto typespec = handle_api(npiTypespec, signal);
    if (!typespec) return false;
    auto ranges = iterate_api(npiRange, typespec);
    bool known = false;
    if (ranges) {
        if (auto range = scan_api(ranges)) {
            known = fixed_index(range, npiLeftRange, left) &&
                fixed_index(range, npiRightRange, right) &&
                std::abs(static_cast<long long>(left) - right) + 1 == width;
            release_api(range);
            if (auto extra = scan_api(ranges)) {
                release_api(extra);
                release_api(ranges);
                known = false;
            }
        }
    }
    release_api(typespec);
    return known;
}

static bool collect_output_parts(npiHandle actual, std::vector<OutputPortPart>& parts,
                                 unsigned depth, unsigned& remaining) {
    if (depth == 16 || remaining == 0) return false;
    --remaining;
    if (!is_concat(actual)) {
        auto endpoint = port_endpoint(actual);
        const int width = get_int(npiSize, actual);
        auto parent = endpoint.selected ? handle_api(npiParent, actual) : nullptr;
        auto typespec = handle_api(npiTypespec, parent ? parent : actual);
        const bool logic = typespec && get_int(npiType, typespec) == npiLogicTypespec;
        if (typespec) release_api(typespec);
        if (parent) release_api(parent);
        const bool known = !endpoint.instance.empty() && !endpoint.unresolved && width > 0 && logic;
        if (!endpoint.instance.empty()) {
            int left = endpoint.selected ? endpoint.range[0] : 0;
            int right = endpoint.selected ? endpoint.range[1] : 0;
            const bool range_known = known && (endpoint.selected
                ? std::abs(static_cast<long long>(left) - right) + 1 == width
                : packed_port_range(actual, width, left, right));
            parts.push_back({std::move(endpoint), width, left, right, range_known});
        }
        return known;
    }
    auto iterator = iterate_api(npiOperand, actual);
    if (!iterator) return false;
    bool valid = true;
    while (auto operand = scan_api(iterator)) {
        valid &= collect_output_parts(operand, parts, depth + 1, remaining);
        release_api(operand);
        if (remaining == 0) {
            release_api(iterator);
            return false;
        }
    }
    return valid;
}

static PortEndpoint output_part_range(const OutputPortPart& part, int offset, int width) {
    auto endpoint = part.endpoint;
    if (width < part.width) {
        const int direction = part.left <= part.right ? 1 : -1;
        endpoint.selected = true;
        endpoint.range[0] = part.left + direction * offset;
        endpoint.range[1] = part.left + direction * (offset + width - 1);
    }
    return endpoint;
}

static void emit_output_concat(npiHandle actual, npiHandle low, PortEndpoint formal,
                               const std::string& file, int line, int width,
                               PortLinkCB link, PortGapCB gap, void* user) {
    if (formal.instance.empty() || formal.selected || formal.unresolved) return;
    std::vector<OutputPortPart> parts;
    unsigned remaining = 64;
    const bool known = collect_output_parts(actual, parts, 0, remaining);
    int left = 0, right = 0;
    const bool formal_range = packed_port_range(low, width, left, right);
    const int direction = left <= right ? 1 : -1;
    long long target_width = 0;
    bool valid = known && formal_range && !file.empty() && line > 0 && width > 0 && !parts.empty();
    for (const auto& part : parts) {
        valid &= part.width > 0 && part.endpoint.instance != formal.instance;
        target_width += part.width;
    }
    int signedness = 0;
    const long long extra = target_width - width;
    if (valid && extra > 0 && extra <= 4096) {
        auto typespec = handle_api(npiTypespec, low);
        signedness = typespec ? get_int(npiSigned, typespec) : get_int(npiSigned, low);
        if (typespec) release_api(typespec);
        int extension = static_cast<int>(extra);
        for (const auto& part : parts) {
            if (extension < part.width) {
                valid &= extension == 0 || part.range_known;
                break;
            }
            extension -= part.width;
        }
    }
    if (!valid || extra > 4096 || (signedness != 0 && signedness != 1)) {
        gap(user, formal.instance.c_str(), formal.signal.c_str(), false);
        for (const auto& part : parts)
            gap(user, part.endpoint.instance.c_str(), part.endpoint.signal.c_str(), true);
        return;
    }
    // Align the least significant ends, as for a packed assignment.
    formal.selected = width > 1;
    int offset = width > target_width ? width - static_cast<int>(target_width) : 0;
    int extension = extra > 0 ? static_cast<int>(extra) : 0;
    const int sign_range[] = {left, left};
    for (const auto& part : parts) {
        const int prefix = std::min(extension, part.width);
        extension -= prefix;
        if (prefix > 0) {
            const auto target = output_part_range(part, 0, prefix);
            link(user, signedness ? formal.instance.c_str() : nullptr,
                 signedness ? formal.signal.c_str() : nullptr,
                 signedness && formal.selected ? sign_range : nullptr,
                 target.instance.c_str(), target.signal.c_str(), target.selected ? target.range : nullptr,
                 file.c_str(), line, 0, prefix);
        }
        if (prefix < part.width) {
            const int data_width = part.width - prefix;
            formal.range[0] = left + direction * offset;
            offset += data_width;
            formal.range[1] = left + direction * (offset - 1);
            emit_port_connection(formal, output_part_range(part, prefix, data_width),
                                 file, line, data_width, link, gap, user);
        }
    }
}

static void emit_port_links(npiHandle module, PortDeclarationCB declaration,
                            PortLinkCB link, PortGapCB gap,
                            PortExpressionCB expression, void* user, int& remaining) {
    if (remaining <= 0) return;
    auto ports = iterate_api(npiPort, module);
    if (!ports) return;
    const auto instance = property(npiFullName, module);
    while (auto port = scan_api(ports)) {
        int direction = get_int(npiDirection, port);
        if (direction == npiInput || direction == npiOutput || direction == npiInout) {
            auto high = handle_api(npiHighConn, port);
            auto low = handle_api(npiLowConn, port);
            auto signal = property(npiName, port);
            if (signal.empty() && low) signal = port_endpoint(low).signal;
            if (!signal.empty()) {
                const char* direction_name = direction == npiInput ? "input"
                    : direction == npiOutput ? "output" : "inout";
                declaration(user, instance.c_str(), signal.c_str(), direction_name);
            }
            if (high && low) {
                auto external = port_endpoint(high);
                auto internal = port_endpoint(low);
                auto file = property(npiPortInstFile, port);
                int line = get_int(npiPortInstLineNo, port);
                const int high_width = get_int(npiSize, high);
                const int low_width = get_int(npiSize, low);
                int common_width = high_width == low_width ? high_width : 0;
                // NPI can omit the indexed actual's size. The independent
                // reader still has to confirm an unconverted expression of this width.
                if (high_width == 0 && low_width > 0 &&
                    get_int(npiType, high) == npiIndexedPartSelect &&
                    get_int(npiSize, port) == low_width)
                    common_width = low_width;
                const int actual_kind = get_int(npiType, high);
                if (direction == npiInput && (actual_kind == npiOperation || actual_kind == npiConstant))
                    emit_input_expression(high, internal, file, line, high_width, low_width, expression, gap, user);
                else if (direction != npiOutput)
                    emit_port_connection(external, internal, file, line, common_width, link, gap, user);
                if (direction == npiOutput && is_concat(high))
                    emit_output_concat(high, low, internal, file, line, low_width, link, gap, user);
                else if (direction != npiInput)
                    emit_port_connection(internal, external, file, line, common_width, link, gap, user);
            }
            if (high) release_api(high);
            if (low) release_api(low);
        }
        release_api(port);
        if (--remaining == 0) { release_api(ports); break; }
    }
}

static void emit_child_port_links(npiHandle scope, PortDeclarationCB declaration,
                                  PortLinkCB link, PortGapCB gap,
                                  PortExpressionCB expression, void* user,
                                  int& remaining, int depth = 0) {
    if (depth >= 32 || remaining <= 0) return;
    auto children = iterate_api(npiInternalScope, scope);
    if (!children) return;
    while (auto child = scan_api(children)) {
        int kind = get_int(npiType, child);
        if (kind == npiModule) emit_port_links(child, declaration, link, gap, expression, user, remaining);
        else if (kind == npiGenScope || kind == npiModuleArray)
            emit_child_port_links(child, declaration, link, gap, expression, user, remaining, depth + 1);
        release_api(child);
        if (remaining <= 0) { release_api(children); break; }
    }
}
using AssertionCB = int (*)(void*, const char*, const char*, uint64_t, uint64_t);
using TransactionCB = int (*)(void*, int64_t, const char*, const char*, const char*, uint64_t, uint64_t, int);
using TransactionFilterCB = int (*)(void*, uint64_t, uint64_t, int);
using StreamCB = int (*)(void*, const char*);
using AttributeCB = void (*)(void*, const char*, const char*, const char*);
using TransactionFrameCB = void (*)(void*, int, unsigned, const char*, unsigned);
using RelationCB = void (*)(void*, const char*, int64_t, int64_t);
using TransactionBlockCB = void (*)(void*, const char*, int64_t, uint64_t, uint64_t, unsigned, int);
struct TransactionBlockRange {
    const char* stream;
    int64_t id;
    uint64_t first;
    unsigned count;
};
namespace {
bool init_fsdb_api(const char* home, const char* log_directory) {
    if (initialized) {
        error_text = "FSDB verification data requires a separate Verdi backend process";
        return false;
    }
    if (fsdb_api_users) {
        ++fsdb_api_users;
        return true;
    }
    if (!lib) {
        const std::string library = std::string(home) + "/share/NPI/lib/linux64/libNPI.so";
        lib = dlopen(library.c_str(), RTLD_NOW | RTLD_GLOBAL);
        if (!lib) { error_text = dlerror(); return false; }
    }
    if (!bind(init_api, "_Z8npi_initRiRPPc") || !bind(end_api, "_Z7npi_endv")) return false;
    char application[4096] = {};
    if (readlink("/proc/self/exe", application, sizeof(application) - 1) < 0) {
        error_text = "Cannot resolve the Verdi backend executable path";
        return false;
    }
    char no_logo[] = "-nologo";
    char log_option[] = "-logdir";
    std::string log_path(log_directory);
    char* args[] = {application, no_logo, log_option, &log_path[0], nullptr};
    char** argv = args;
    int argc = 4;
    if (!init_api(argc, argv)) { error_text = "Could not initialize Verdi NPI"; return false; }
    ++fsdb_api_users;
    return true;
}
struct FsdbVerification {
    decltype(&npi_fsdb_open) open;
    decltype(&npi_fsdb_close) close;
    decltype(&npi_fsdb_file_property_str) file_string;
    decltype(&npi_fsdb_file_property) file_property;
    npiFsdbFileHandle file = nullptr;
    bool active = false;

    bool load(const char* home, const char* path, const char* logs) {
        if (!init_fsdb_api(home, logs)) return false;
        active = true;
        if (!bind(open, "_Z13npi_fsdb_openPKc") ||
            !bind(close, "_Z14npi_fsdb_closePv") ||
            !bind(file_string, "_Z26npi_fsdb_file_property_str23npiFsdbFilePropertyTypePv") ||
            !bind(file_property, "_Z22npi_fsdb_file_property23npiFsdbFilePropertyTypePvPi"))
            return false;
        file = open(path);
        if (!file) error_text = "Could not open the FSDB verification database";
        return file != nullptr;
    }

    void metadata(void (*scale)(void*, const char*), void* user, int* file_complete) {
        const auto unit = file_string(npiFsdbFileScaleUnit, file);
        if (unit) scale(user, unit);
        NPI_INT32 complete = 0;
        if (file_property(npiFsdbFileIsCompleted, file, &complete)) *file_complete = complete;
    }

    ~FsdbVerification() {
        if (file) close(file);
        if (active && --fsdb_api_users == 0) end_api();
        fflush(stdout);
    }
};

using ObjectSignalCB = void (*)(void*, const char*, uint32_t, int);
using ObjectEventCB = int (*)(void*, uint64_t, const char*, int64_t);

struct FsdbObjectReader {
    FsdbVerification database;
    decltype(&npi_fsdb_iter_top_scope) top_scopes;
    decltype(&npi_fsdb_iter_child_scope) child_scopes;
    decltype(&npi_fsdb_iter_scope_next) next_scope;
    decltype(&npi_fsdb_iter_scope_stop) stop_scopes;
    decltype(&npi_fsdb_scope_property_str) scope_string;
    decltype(&npi_fsdb_scope_by_name) scope_by_name;
    decltype(&npi_fsdb_iter_sig) scope_signals;
    decltype(&npi_fsdb_iter_member) members;
    decltype(&npi_fsdb_iter_sig_next) next_signal;
    decltype(&npi_fsdb_iter_sig_stop) stop_signals;
    decltype(&npi_fsdb_sig_property) property;
    decltype(&npi_fsdb_sig_property_str) signal_string;
    decltype(&npi_fsdb_sig_by_name) by_name;
    decltype(&npi_fsdb_create_vct) create_cursor;
    decltype(&npi_fsdb_release_vct) release_cursor;
    decltype(&npi_fsdb_goto_time) seek;
    decltype(&npi_fsdb_goto_first) first;
    decltype(&npi_fsdb_goto_next) next;
    decltype(&npi_fsdb_vct_time) time;
    decltype(&npi_fsdb_vct_value) value;
    decltype(&npi_fsdb_vct_seq_num) sequence;

    bool load(const char* home, const char* path, const char* logs) {
        return database.load(home, path, logs) &&
            bind(top_scopes, "_Z23npi_fsdb_iter_top_scopePv") &&
            bind(child_scopes, "_Z25npi_fsdb_iter_child_scopePv") &&
            bind(next_scope, "_Z24npi_fsdb_iter_scope_nextPv") &&
            bind(stop_scopes, "_Z24npi_fsdb_iter_scope_stopPv") &&
            bind(scope_string, "_Z27npi_fsdb_scope_property_str24npiFsdbScopePropertyTypePv") &&
            bind(scope_by_name, "_Z22npi_fsdb_scope_by_namePvPKcS_") &&
            bind(scope_signals, "_Z17npi_fsdb_iter_sigPv") &&
            bind(members, "_Z20npi_fsdb_iter_memberPv") &&
            bind(next_signal, "_Z22npi_fsdb_iter_sig_nextPv") &&
            bind(stop_signals, "_Z22npi_fsdb_iter_sig_stopPv") &&
            bind(property, "_Z21npi_fsdb_sig_property22npiFsdbSigPropertyTypePvPi") &&
            bind(signal_string, "_Z25npi_fsdb_sig_property_str22npiFsdbSigPropertyTypePv") &&
            bind(by_name, "_Z20npi_fsdb_sig_by_namePvPKcS_") &&
            bind(create_cursor, "_Z19npi_fsdb_create_vctPv") &&
            bind(release_cursor, "_Z20npi_fsdb_release_vctPv") &&
            bind(seek, "_Z18npi_fsdb_goto_timePvy") &&
            bind(first, "_Z19npi_fsdb_goto_firstPv") &&
            bind(next, "_Z18npi_fsdb_goto_nextPv") &&
            bind(time, "_Z17npi_fsdb_vct_timePvPy") &&
            bind(value, "_Z18npi_fsdb_vct_valuePvP12npiFsdbValue") &&
            bind(sequence, "_Z20npi_fsdb_vct_seq_numPvPj");
    }

    int prop(npiFsdbSigPropertyType type, npiFsdbSigHandle signal) {
        NPI_INT32 result = 0;
        property(type, signal, &result);
        return result;
    }

    void signals(npiFsdbSigIter iter, ObjectSignalCB emit, void* user, int& remaining, unsigned depth = 0) {
        if (!iter) return;
        while (auto signal = next_signal(iter)) {
            if (!remaining) { stop_signals(iter); return; }
            if (depth >= 32) { remaining = 0; stop_signals(iter); return; }
            if (!depth && prop(npiFsdbSigCompositeType, signal) != npiFsdbSigCtClassObject)
                continue;
            if (prop(npiFsdbSigHasMember, signal)) {
                signals(members(signal), emit, user, remaining, depth + 1);
            } else if (depth) {
                const auto name = signal_string(npiFsdbSigFullName, signal);
                const bool real = prop(npiFsdbSigIsReal, signal) != 0;
                const auto width = real ? 1 : prop(npiFsdbSigRangeSize, signal);
                if (name && width > 0 && width <= 65536) {
                    emit(user, name, width, real ? 2 : (prop(npiFsdbSigIsString, signal) != 0));
                    --remaining;
                }
            }
        }
    }

    void scopes(npiFsdbScopeIter iter, ObjectSignalCB emit, void* user, int& remaining, unsigned depth = 0) {
        if (!iter) return;
        while (auto scope = next_scope(iter)) {
            if (!remaining) { stop_scopes(iter); return; }
            if (depth >= 32) { remaining = 0; stop_scopes(iter); return; }
            if (depth == 0) {
                const auto name = scope_string(npiFsdbScopeName, scope);
                if (!name || std::strcmp(name, "$object_root") != 0) continue;
            } else {
                signals(scope_signals(scope), emit, user, remaining);
            }
            scopes(child_scopes(scope), emit, user, remaining, depth + 1);
        }
    }

    npiFsdbSigHandle find_member(npiFsdbSigIter iter, const std::string& target, unsigned depth = 0) {
        if (!iter) return nullptr;
        while (auto signal = next_signal(iter)) {
            const auto name = signal_string(npiFsdbSigFullName, signal);
            if (!name) continue;
            npiFsdbSigHandle found = nullptr;
            if (target == name) {
                found = signal;
            } else if (depth < 31 && target.compare(0, std::strlen(name) + 1, std::string(name) + ".") == 0 &&
                       prop(npiFsdbSigHasMember, signal)) {
                found = find_member(members(signal), target, depth + 1);
            }
            if (found) {
                stop_signals(iter);
                return found;
            }
        }
        return nullptr;
    }

    int query(const char* name, uint64_t start, uint64_t end, bool text, bool ordered,
              bool include_sequence, ObjectEventCB emit, void* user) {
        auto signal = by_name(database.file, name, nullptr);
        if (!signal) {
            // The SDK can enumerate inherited members even when lookup by full name misses them.
            const std::string target(name);
            const auto ordinal = target.find('@');
            const auto separator = ordinal == std::string::npos ? ordinal : target.rfind('.', ordinal);
            if (separator != std::string::npos) {
                const auto scope = scope_by_name(database.file, target.substr(0, separator).c_str(), nullptr);
                if (scope) signal = find_member(scope_signals(scope), target);
            }
        }
        if (!signal) return -1;
        const bool real = prop(npiFsdbSigIsReal, signal) != 0;
        const auto cursor = create_cursor(signal);
        if (!cursor) return -1;
        struct Cursor {
            npiFsdbVctHandle handle;
            decltype(&npi_fsdb_release_vct) release;
            ~Cursor() { release(handle); }
        } guard{cursor, release_cursor};
        const auto boundary = ordered && start ? start - 1 : start;
        if ((!boundary || !seek(cursor, boundary)) && !first(cursor)) return 0;
        std::string previous;
        uint64_t previous_time = 0;
        bool pending = false;
        do {
            npiFsdbTime tick;
            if (!time(cursor, &tick)) return -1;
            if (tick > end) break;
            npiFsdbValue sample = {};
            sample.format = real ? npiFsdbRealVal : (text ? npiFsdbStringVal : npiFsdbBinStrVal);
            if (!value(cursor, &sample)) return -1;
            std::string display;
            if (real) {
                std::ostringstream number;
                number.imbue(std::locale::classic());
                number << std::setprecision(std::numeric_limits<double>::max_digits10) << sample.value.real;
                display = number.str();
            }
            else if (!sample.value.str) return -1;
            const char* sample_text = real ? display.c_str() : sample.value.str;
            if (ordered) {
                npiFsdbSeqNum order;
                const int64_t ordinal = include_sequence && sequence(cursor, &order)
                    ? static_cast<int64_t>(order) : -1;
                if (!emit(user, tick, sample_text, ordinal)) return 1;
            } else {
                if (pending && previous_time != tick && !emit(user, previous_time, previous.c_str(), -1))
                    return 1;
                previous = sample_text;
                previous_time = tick;
                pending = true;
            }
        } while (next(cursor));
        return pending && !emit(user, previous_time, previous.c_str(), -1) ? 1 : 0;
    }
};

struct AssertionReader {
    decltype(&npi_fsdb_iter_top_scope) top_scopes;
    decltype(&npi_fsdb_iter_child_scope) child_scopes;
    decltype(&npi_fsdb_iter_scope_next) next_scope;
    decltype(&npi_fsdb_iter_scope_stop) stop_scopes;
    decltype(&npi_fsdb_iter_sig) scope_signals;
    decltype(&npi_fsdb_iter_top_sig) top_signals;
    decltype(&npi_fsdb_iter_sig_next) next_signal;
    decltype(&npi_fsdb_iter_sig_stop) stop_signals;
    decltype(&npi_fsdb_sig_property) signal_property;
    decltype(&npi_fsdb_sig_property_str) signal_string;
    decltype(&npi_fsdb_create_vct) create_cursor;
    decltype(&npi_fsdb_release_vct) free_cursor;
    decltype(&npi_fsdb_sig_by_name) by_name;
    decltype(&npi_fsdb_goto_time) seek;
    decltype(&npi_fsdb_goto_first) first;
    decltype(&npi_fsdb_goto_next) next;
    decltype(&npi_fsdb_vct_duration) duration;
    decltype(&npi_fsdb_vct_value_format) value_format;
    decltype(&npi_fsdb_vct_value) value;
    npiFsdbSigIter signals = nullptr;
    std::vector<npiFsdbScopeIter> scopes;
    npiFsdbVctHandle cursor = nullptr;
    std::string name;
    uint32_t unreadable = 0;

    ~AssertionReader() {
        if (cursor) free_cursor(cursor);
        if (signals) stop_signals(signals);
        for (auto iter : scopes) stop_scopes(iter);
    }

    bool open_cursor(const char* requested_path) {
        for (;;) {
            if (signals) {
                if (auto signal = next_signal(signals)) {
                    NPI_INT32 kind;
                    if (!signal_property(npiFsdbSigAssertionType, signal, &kind)) continue;
                    const auto path = signal_string(npiFsdbSigFullName, signal);
                    if (!path) { ++unreadable; continue; }
                    if (requested_path && std::strcmp(requested_path, path) != 0) continue;
                    name = path;
                    cursor = create_cursor(signal);
                    if (!cursor) { ++unreadable; continue; }
                    if (first(cursor)) return true;
                    free_cursor(cursor);
                    cursor = nullptr;
                    continue;
                }
                signals = nullptr;
            }
            if (scopes.empty()) return false;
            const auto scope = next_scope(scopes.back());
            if (!scope) {
                scopes.pop_back();
                continue;
            }
            signals = scope_signals(scope);
            if (auto children = child_scopes(scope)) {
                if (scopes.size() < 512) scopes.push_back(children);
                else { ++unreadable; stop_scopes(children); }
            }
        }
    }

    void read(AssertionCB emit, void* user, const char* requested_path) {
        while (cursor || open_cursor(requested_path)) {
            npiFsdbTime start, end;
            npiFsdbValue status = {};
            value_format(cursor, status.format);
            const bool string_value = status.format == npiFsdbStringVal ||
                                      status.format == npiFsdbEnumStrVal;
            if (!duration(cursor, &start, &end) || end < start ||
                !string_value || !value(cursor, &status) || !status.value.str) {
                ++unreadable;
            } else if (!emit(user, name.c_str(), status.value.str, start, end)) {
                return;
            }
            if (!next(cursor)) {
                free_cursor(cursor);
                cursor = nullptr;
            }
        }
    }

    bool read_block(npiFsdbFileHandle file, const char* path, uint64_t first_end,
                    unsigned rows, AssertionCB emit, void* user) {
        if (!by_name || !seek) return false;
        auto signal = by_name(file, path, nullptr);
        NPI_INT32 kind;
        if (!signal || !signal_property(npiFsdbSigAssertionType, signal, &kind)) return false;
        auto full_name = signal_string(npiFsdbSigFullName, signal);
        if (!full_name || std::strcmp(full_name, path) != 0) return false;
        std::unique_ptr<void, decltype(free_cursor)> block(create_cursor(signal), free_cursor);
        if (!block) return false;
        const auto handle = block.get();
        if (!(first_end && seek(handle, first_end - 1)) && !first(handle)) return false;
        npiFsdbTime start, end;
        for (unsigned skipped = 0;; ++skipped) {
            if (!duration(handle, &start, &end) || end > first_end) return false;
            if (end == first_end) break;
            if (skipped == 4096 || !next(handle)) return false;
        }
        for (unsigned i = 0; i < rows; ++i) {
            npiFsdbValue status = {};
            value_format(handle, status.format);
            if (end < start || (status.format != npiFsdbStringVal && status.format != npiFsdbEnumStrVal) ||
                !value(handle, &status) || !status.value.str || !emit(user, path, status.value.str, start, end))
                return false;
            if (i + 1 < rows && (!next(handle) || !duration(handle, &start, &end))) return false;
        }
        return true;
    }
};

struct AssertionScan {
    FsdbVerification database;
    AssertionReader reader;
};

struct TransactionReader {
    decltype(&npi_fsdb_iter_top_tr_scope) top;
    decltype(&npi_fsdb_iter_child_scope) children;
    decltype(&npi_fsdb_iter_scope_next) next_scope;
    decltype(&npi_fsdb_iter_scope_stop) stop_scopes;
    decltype(&npi_fsdb_iter_stream) streams;
    decltype(&npi_fsdb_iter_stream_next) next_stream;
    decltype(&npi_fsdb_iter_stream_stop) stop_streams;
    decltype(&npi_fsdb_stream_property_str) stream_name;
    decltype(&npi_fsdb_add_to_stream_list) add;
    decltype(&npi_fsdb_load_trans) load;
    decltype(&npi_fsdb_create_trt) create;
    decltype(&npi_fsdb_create_trt_by_id) create_by_id;
    decltype(&npi_fsdb_trt_stream) row_stream;
    decltype(&npi_fsdb_release_trt) release;
    decltype(&npi_fsdb_goto_first) first;
    decltype(&npi_fsdb_goto_next) next;
    decltype(&npi_fsdb_trt_id) id;
    decltype(&npi_fsdb_trt_name) label;
    decltype(&npi_fsdb_trt_time) time;
    decltype(&npi_fsdb_trt_type) type;
    decltype(&npi_fsdb_trt_is_unfinished) unfinished;
    decltype(&npi_fsdb_trt_attr_count) attr_count;
    decltype(&npi_fsdb_trt_attr) attr_handle;
    decltype(&npi_fsdb_attr_property_str) attr_name;
    decltype(&npi_fsdb_attr_property) attr_property;
    decltype(&npi_fsdb_trt_attr_value) attr_value;
    decltype(&npi_fsdb_trt_call_stack_count) stack_count;
    decltype(&npi_fsdb_trt_call_stack) stack_frame;
    decltype(&npi_fsdb_iter_relation) relations;
    decltype(&npi_fsdb_iter_relation_next) next_relation;
    decltype(&npi_fsdb_iter_relation_stop) stop_relations;
    decltype(&npi_fsdb_relation_property_str) relation_name;
    decltype(&npi_fsdb_iter_related_trt) related;
    decltype(&npi_fsdb_iter_trt_next) next_related;
    decltype(&npi_fsdb_iter_trt_stop) stop_related;
    std::vector<npiFsdbStreamHandle> selected;
    std::vector<std::pair<npiFsdbRelationHandle, std::string>> kinds;
    TransactionCB emit;
    TransactionFilterCB filter;
    StreamCB select_stream;
    AttributeCB attr;
    TransactionFrameCB frame;
    RelationCB edge;
    TransactionBlockCB block;
    void* user;
    uint32_t unreadable = 0;
    bool truncated = false;

    void collect(npiFsdbScopeIter iterator, unsigned depth = 0) {
        if (!iterator) return;
        if (depth >= 512) { truncated = true; stop_scopes(iterator); return; }
        while (auto scope = next_scope(iterator)) {
            if (auto items = streams(scope)) {
                while (auto stream = next_stream(items)) {
                    const auto name = stream_name(npiFsdbStreamFullName, stream);
                    if (!name) { ++unreadable; continue; }
                    const int selection = select_stream(user, name);
                    if (selection < 0) {
                        truncated = true;
                        stop_streams(items);
                        stop_scopes(iterator);
                        return;
                    }
                    if (selection == 0) continue;
                    if (selected.size() == 4096) {
                        truncated = true;
                        stop_streams(items);
                        stop_scopes(iterator);
                        return;
                    }
                    selected.push_back(stream);
                }
            }
            collect(children(scope), depth + 1);
        }
    }

    void attributes(npiFsdbTrtHandle cursor, bool presence_only = false) {
        const auto count = attr_count(cursor);
        if (!presence_only && count > 256) truncated = true;
        const auto limit = presence_only ? count : std::min(count, 256u);
        for (unsigned index = 0; index < limit; ++index) {
            const auto handle = attr_handle(cursor, index);
            if (!handle) { ++unreadable; continue; }
            const auto raw_name = attr_name(npiFsdbAttrName, handle);
            if (!raw_name || !*raw_name) { ++unreadable; continue; }
            const std::string name(raw_name);
            NPI_INT32 tag = 0;
            if (attr_property(npiFsdbAttrIsTag, handle, &tag) && tag) {
                attr(user, name.c_str(), "tag", "");
                continue;
            }
            if (presence_only) {
                attr(user, name.c_str(), "attribute", "");
                continue;
            }
            npiFsdbValue value = {};
            if (!attr_value(cursor, index, &value)) {
                value = {};
                value.format = npiFsdbStringVal;
                if (!attr_value(cursor, index, &value)) {
                    attr(user, name.c_str(), "unavailable", "");
                    ++unreadable;
                    continue;
                }
            }
            const char* format = "text";
            const char* text = nullptr;
            std::string number;
            switch (value.format) {
                case npiFsdbBinStrVal: format = "binary"; text = value.value.str; break;
                case npiFsdbOctStrVal: format = "octal"; text = value.value.str; break;
                case npiFsdbDecStrVal: format = "integer"; text = value.value.str; break;
                case npiFsdbHexStrVal: format = "hex"; text = value.value.str; break;
                case npiFsdbStringVal:
                case npiFsdbEnumStrVal: text = value.value.str; break;
                case npiFsdbSintVal: number = std::to_string(value.value.sint); break;
                case npiFsdbUintVal: number = std::to_string(value.value.uint); break;
                case npiFsdbSint64Val: number = std::to_string(value.value.sint64); break;
                case npiFsdbUint64Val: number = std::to_string(value.value.uint64); break;
                case npiFsdbRealVal: {
                    char display[64];
                    std::snprintf(display, sizeof(display), "%.17g", value.value.real);
                    attr(user, name.c_str(), "real", display);
                    continue;
                }
                default: break;
            }
            if (!number.empty()) { format = "integer"; text = number.c_str(); }
            if (text) {
                const size_t length = strnlen(text, 8193);
                if (length <= 8192) attr(user, name.c_str(), format, text);
                else { truncated = true; attr(user, name.c_str(), "unavailable", ""); }
            } else { ++unreadable; attr(user, name.c_str(), "unavailable", ""); }
        }
    }

    void call_stack(npiFsdbTrtHandle cursor, npiFsdbCallStackType boundary) {
        if (!stack_count || !stack_frame) return;
        const auto count = stack_count(cursor, boundary);
        constexpr unsigned max_frames = 128;
        if (count > max_frames) truncated = true;
        for (unsigned index = 0; index < std::min(count, max_frames); ++index) {
            npiFsdbCallStackValue location = {};
            if (!stack_frame(cursor, index, &location, boundary) ||
                !location.fileName || !*location.fileName || !location.lineNum) {
                ++unreadable;
                continue;
            }
            frame(user, boundary == npiFsdbCallStackEnd, index, location.fileName, location.lineNum);
        }
    }

    void edges(npiFsdbTrtHandle cursor, int64_t current, bool presence_only = false,
               bool parents_only = false) {
        unsigned count = 0;
        for (const auto& kind : kinds) {
            if (parents_only && kind.second != "parent-child") continue;
            for (const auto direction : {npiFsdbRelationDirMaster, npiFsdbRelationDirSlave}) {
                if (parents_only && direction != npiFsdbRelationDirMaster) continue;
                const auto iterator = related(cursor, kind.first, direction);
                if (!iterator) continue;
                while (auto other = next_related(iterator)) {
                    if (!presence_only && ++count > 512) {
                        truncated = true;
                        stop_related(iterator);
                        return;
                    }
                    const auto target = id(other);
                    if (direction == npiFsdbRelationDirSlave)
                        edge(user, kind.second.c_str(), current, target);
                    else edge(user, kind.second.c_str(), target, current);
                }
            }
        }
    }

    void read_relation_kinds(npiFsdbFileHandle file) {
        if (auto iterator = relations(file)) {
            while (auto relation = next_relation(iterator)) {
                if (kinds.size() == 256) {
                    truncated = true;
                    stop_relations(iterator);
                    break;
                }
                const auto name = relation_name(npiFsdbRelationName, relation);
                if (name) kinds.emplace_back(relation, name);
            }
        }
    }

    bool read_row(npiFsdbTrtHandle cursor, const char* stream, npiFsdbTime start,
                  npiFsdbTime end, bool open) {
        npiFsdbTrtType kind = npiFsdbTrtTransaction;
        const char* category = "unknown";
        if (type(cursor, &kind)) switch (kind) {
            case npiFsdbTrtMessage: category = "message"; break;
            case npiFsdbTrtTransaction: category = "transaction"; break;
            case npiFsdbTrtAction: category = "action"; break;
            case npiFsdbTrtGroup: category = "group"; break;
        }
        const auto title = label(cursor);
        const auto transaction = id(cursor);
        const int detail = emit(user, transaction, stream, title ? title : "", category, start, end, open);
        if (!detail)
            return false;
        if (detail == 3) return true;
        if (detail == 4) {
            edges(cursor, transaction, true);
            return true;
        }
        if (detail == 5) {
            attributes(cursor, true);
            return true;
        }
        if (detail == 6) {
            edges(cursor, transaction, false, true);
            return true;
        }
        attributes(cursor);
        if (detail == 2) return true;
        call_stack(cursor, npiFsdbCallStackBegin);
        if (!open) call_stack(cursor, npiFsdbCallStackEnd);
        edges(cursor, transaction);
        return true;
    }

    void read_id(npiFsdbFileHandle file, int64_t requested_id) {
        const auto cursor = create_by_id(file, requested_id);
        if (!cursor) return;
        const auto stream = row_stream(cursor);
        const auto name = stream ? stream_name(npiFsdbStreamFullName, stream) : nullptr;
        npiFsdbTime start = 0, end = 0;
        const bool open = unfinished(cursor) != 0;
        if (name && id(cursor) == requested_id && time(cursor, &start, &end) &&
            (open || end >= start)) {
            const std::string stream_name_copy(name);
            select_stream(user, stream_name_copy.c_str());
            filter(user, start, end, open);
            if (!read_row(cursor, stream_name_copy.c_str(), start, end, open))
                truncated = true;
        } else ++unreadable;
        release(cursor);
    }

    bool read_blocks(npiFsdbFileHandle file, const TransactionBlockRange* ranges, size_t length) {
        if (!create_by_id || !row_stream) return false;
        collect(top(file));
        read_relation_kinds(file);
        for (size_t i = 0; i < length; ++i) {
            const auto& range = ranges[i];
            const auto cursor = create_by_id(file, range.id);
            if (!cursor) return false;
            const auto stream = row_stream(cursor);
            const auto name = stream ? stream_name(npiFsdbStreamFullName, stream) : nullptr;
            bool valid = name && std::strcmp(name, range.stream) == 0 && id(cursor) == range.id;
            bool limit_reached = false;
            for (unsigned j = 0; valid && j < range.count; ++j) {
                npiFsdbTime start = 0, end = 0;
                const bool open = unfinished(cursor) != 0;
                valid = time(cursor, &start, &end) && (open || end >= start) &&
                        (j != 0 || start == range.first);
                if (!valid) break;
                const int match = filter(user, start, end, open);
                if (match < 0) break;
                if (match > 0 && !read_row(cursor, range.stream, start, end, open)) {
                    truncated = true;
                    limit_reached = true;
                    break;
                }
                if (j + 1 < range.count) valid = next(cursor);
            }
            release(cursor);
            if (!valid) return false;
            if (limit_reached) break;
        }
        return true;
    }

    void read(npiFsdbFileHandle file) {
        collect(top(file));
        if (selected.empty()) return;
        read_relation_kinds(file);
        for (const auto stream : selected) {
            if (!add(file, stream)) ++unreadable;
        }
        if (!load(file)) {
            error_text = "Verdi could not load the FSDB transaction streams";
            throw 0;
        }
        for (const auto stream : selected) {
            const auto raw_name = stream_name(npiFsdbStreamFullName, stream);
            if (!raw_name) { ++unreadable; continue; }
            const std::string name(raw_name);
            const auto cursor = create(stream);
            if (!cursor) { ++unreadable; continue; }
            bool keep_reading = true;
            int64_t block_id = 0;
            uint64_t block_first = 0, block_end = 0, previous_start = 0;
            unsigned block_count = 0;
            bool block_open = false;
            bool end_of_stream = true;
            const auto flush_block = [&] {
                if (block && block_count) {
                    block(user, name.c_str(), block_id, block_first, block_end, block_count, block_open);
                    block_count = 0;
                }
            };
            // A time seek can skip intervals that are still active. Scan from the first
            // transaction in each selected stream and stop at the upper time bound.
            if (first(cursor)) do {
                npiFsdbTime start = 0, end = 0;
                const bool open = unfinished(cursor) != 0;
                if (!time(cursor, &start, &end) || (!open && end < start)) {
                    ++unreadable;
                    continue;
                }
                const int match = filter(user, start, end, open);
                if (match < 0) {
                    end_of_stream = false;
                    flush_block();
                    if (block) block(user, name.c_str(), 0, start, 0, 0, 0);
                    break;
                }
                if (block) {
                    if (start < previous_start) ++unreadable;
                    previous_start = start;
                    if (!block_count) {
                        block_id = id(cursor);
                        block_first = start;
                        block_end = 0;
                        block_open = false;
                    }
                    block_end = std::max(block_end, static_cast<uint64_t>(end));
                    block_open |= open;
                    if (++block_count == 512) flush_block();
                }
                if (match == 0) continue;
                keep_reading = read_row(cursor, name.c_str(), start, end, open);
                if (!keep_reading) break;
            } while (next(cursor));
            flush_block();
            if (block && end_of_stream && keep_reading) block(user, name.c_str(), 0, 0, 0, 0, 1);
            release(cursor);
            if (!keep_reading) { truncated = true; break; }
        }
    }
};
}

struct PackedStructLeaf {
    std::string path;
    int width;
};

static bool packed_struct_leaves(npiHandle type, const std::string& object,
                                const std::string& prefix, int depth,
                                std::vector<PackedStructLeaf>& leaves) {
    if (!type || depth > 32) return false;
    int kind = get_int(npiType, type);
    if (kind == npiTypeParameter) {
        auto actual = handle_api(npiTypespec, type);
        if (!actual || actual == type) return false;
        bool valid = packed_struct_leaves(actual, object, prefix, depth + 1, leaves);
        release_api(actual);
        return valid;
    }
    if (kind == npiStructTypespec) {
        if (get_int(npiPacked, type) != 1) return false;
        auto members = iterate_api(npiTypespecMember, type);
        if (!members) return false;
        auto count = leaves.size();
        while (auto member = scan_api(members)) {
            auto name = property(npiName, member);
            auto member_type = handle_api(npiTypespec, member);
            bool valid = !name.empty() &&
                packed_struct_leaves(member_type, object, prefix + "." + name, depth + 1, leaves);
            if (member_type) release_api(member_type);
            release_api(member);
            if (!valid) { release_api(members); return false; }
        }
        return leaves.size() > count;
    }
    if (prefix.empty() || leaves.size() >= 256) return false;
    switch (kind) {
    case npiLogicTypespec: case npiBitTypespec: case npiEnumTypespec:
    case npiIntegerTypespec: case npiIntTypespec: case npiByteTypespec:
    case npiShortIntTypespec: case npiLongIntTypespec: case npiTimeTypespec:
        break;
    default:
        return false;
    }
    auto member = by_name((object + prefix).c_str(), nullptr);
    if (!member) return false;
    int width = get_int(npiSize, member);
    release_api(member);
    if (width < 1 || width > 4096) return false;
    leaves.push_back({prefix.substr(1), width});
    return true;
}

struct ReleaseNpiHandle {
    void operator()(void* handle) const { release_api(handle); }
};
using OwnedNpiHandle = std::unique_ptr<void, ReleaseNpiHandle>;

static bool vhdl_name_equal(const std::string& left, const std::string& right) {
    return left.size() == right.size() && std::equal(left.begin(), left.end(), right.begin(),
        [](unsigned char a, unsigned char b) { return std::tolower(a) == std::tolower(b); });
}

static bool vhdl_coordinate(const char*& cursor, int& result) {
    if (*cursor != '-' && !std::isdigit(static_cast<unsigned char>(*cursor))) return false;
    char* end = nullptr;
    errno = 0;
    const long number = std::strtol(cursor, &end, 10);
    if (end == cursor || errno == ERANGE || number < std::numeric_limits<int>::min() ||
        number > std::numeric_limits<int>::max()) return false;
    cursor = end;
    result = static_cast<int>(number);
    return true;
}

static bool vhdl_bound(npiHandle range, int relation, int& number) {
    OwnedNpiHandle expression(handle_api(relation, range));
    npiValue value = {};
    value.format = npiIntVal;
    if (!expression || !get_value || get_int(npiType, expression.get()) != npiVhIntLiteral ||
        get_value(expression.get(), value, false) != 1) return false;
    number = value.value.integer;
    return true;
}

static OwnedNpiHandle vhdl_field(npiHandle record, const std::string& field) {
    OwnedNpiHandle result;
    if (auto iterator = iterate_api(npiVhElemDecl, record)) {
        while (OwnedNpiHandle member{scan_api(iterator)}) {
            if (vhdl_name_equal(property(npiName, member.get()), field)) result = std::move(member);
        }
    }
    return result;
}

static bool vhdl_array_selection(npiHandle type, const char*& cursor, bool& slice) {
    auto iterator = iterate_api(npiVhConstraint, type);
    if (!iterator) return false;
    bool valid = true;
    bool found = false;
    while (OwnedNpiHandle bounds{scan_api(iterator)}) {
        int left, right, first, last;
        const int direction = get_int(npiVhDirType, bounds.get());
        found = true;
        if (!valid || slice || *cursor != '[' ||
            !vhdl_bound(bounds.get(), npiVhLeftRange, left) ||
            !vhdl_bound(bounds.get(), npiVhRightRange, right) ||
            (direction != npiVhToDir && direction != npiVhDowntoDir) ||
            (direction == npiVhToDir ? left > right : left < right)) {
            valid = false;
            continue;
        }
        ++cursor;
        if (!vhdl_coordinate(cursor, first)) {
            valid = false;
            continue;
        }
        if (*cursor == ':') {
            slice = true;
            ++cursor;
            if (!vhdl_coordinate(cursor, last)) {
                valid = false;
                continue;
            }
        } else {
            last = first;
        }
        const auto extent = std::minmax(left, right);
        if (*cursor != ']' || std::min(first, last) < extent.first ||
            std::max(first, last) > extent.second ||
            (slice && (direction == npiVhToDir ? first > last : first < last))) {
            valid = false;
            continue;
        }
        ++cursor;
    }
    return valid && found;
}

// NPI's lookup may collapse a VHDL selection to its base signal. Follow the
// declared type and verify each FSDB field, index and range before returning it.
static bool emit_vhdl_member(npiHandle signal, const std::string& path, size_t root_length,
                             LocationCB callback, void* user) {
    const char* cursor = path.c_str() + root_length;
    OwnedNpiHandle type(handle_api(npiVhType, signal));
    OwnedNpiHandle field;
    for (int depth = 0; *cursor && depth < 64; ++depth) {
        if (!type) return false;
        const auto code = get_int(npiType, type.get());
        if (*cursor == '.') {
            const char* start = ++cursor;
            while (*cursor && *cursor != '.' && *cursor != '[') ++cursor;
            if (start == cursor) return false;
            if (code != npiVhRecordTypeDecl) {
                type.reset(handle_api(npiVhBaseType, type.get()));
                if (!type || get_int(npiType, type.get()) != npiVhRecordTypeDecl) return false;
            }
            field = vhdl_field(type.get(), std::string(start, cursor));
            if (!field) return false;
            if (*cursor) type.reset(handle_api(npiVhType, field.get()));
        } else if (*cursor == '[') {
            bool slice = false;
            if (!vhdl_array_selection(type.get(), cursor, slice)) return false;
            if (slice && *cursor) return false;
            if (*cursor) {
                auto element = handle_api(npiVhElemType, type.get());
                if (!element) {
                    OwnedNpiHandle base(handle_api(npiVhBaseType, type.get()));
                    if (base) element = handle_api(npiVhElemType, base.get());
                }
                type.reset(element);
            }
        } else {
            return false;
        }
    }
    if (*cursor) return false;
    auto declaration = field ? field.get() : signal;
    const auto file = property(npiFile, declaration);
    const int line = get_int(npiLineNo, declaration);
    if (file.empty() || line < 1) return false;
    const auto root = property(npiFullName, signal);
    const auto instance = root.substr(0, root.rfind('.'));
    OwnedNpiHandle owner(by_name(instance.c_str(), nullptr));
    const auto entity = owner ? property(npiVhEntityName, owner.get()) : "";
    const auto architecture = owner ? property(npiVhArchFile, owner.get()) : "";
    const int first_line = owner ? get_int(npiVhArchLineNo, owner.get()) : 0;
    callback(user, path.c_str(), field ? "npiVhElemDecl" : "npiVhSig", file.c_str(), line,
             entity.c_str(), architecture.c_str(), first_line, instance.c_str(), nullptr, nullptr, nullptr);
    return true;
}

extern "C" {
const char* wave_kdb_error() { return error_text.c_str(); }
int wave_fsdb_object_signals(const char* home, const char* path, const char* logs, ObjectSignalCB emit, void* user) {
    try {
        FsdbObjectReader reader;
        if (!reader.load(home, path, logs)) return -1;
        int remaining = 65536;
        reader.scopes(reader.top_scopes(reader.database.file), emit, user, remaining);
        return remaining ? 0 : 1;
    } catch (...) {
        error_text = "Could not enumerate recorded FSDB objects";
        return -1;
    }
}
int wave_fsdb_object_query(const char* home, const char* path, const char* logs, const char* name,
                           uint64_t start, uint64_t end, int text, int ordered, int sequence,
                           ObjectEventCB emit, void* user) {
    try {
        FsdbObjectReader reader;
        if (!reader.load(home, path, logs)) return -1;
        return reader.query(name, start, end, text, ordered, sequence, emit, user);
    } catch (...) {
        error_text = "Could not read recorded FSDB object waveform";
        return -1;
    }
}
void* wave_fsdb_open_assertions(const char* home, const char* path, const char* log_directory) {
    std::unique_ptr<AssertionScan> scan(new AssertionScan{});
    if (!scan->database.load(home, path, log_directory)) return nullptr;
    auto& reader = scan->reader;
    if (!bind(reader.top_scopes, "_Z23npi_fsdb_iter_top_scopePv") ||
        !bind(reader.child_scopes, "_Z25npi_fsdb_iter_child_scopePv") ||
        !bind(reader.next_scope, "_Z24npi_fsdb_iter_scope_nextPv") ||
        !bind(reader.stop_scopes, "_Z24npi_fsdb_iter_scope_stopPv") ||
        !bind(reader.scope_signals, "_Z17npi_fsdb_iter_sigPv") ||
        !bind(reader.top_signals, "_Z21npi_fsdb_iter_top_sigPv") ||
        !bind(reader.next_signal, "_Z22npi_fsdb_iter_sig_nextPv") ||
        !bind(reader.stop_signals, "_Z22npi_fsdb_iter_sig_stopPv") ||
        !bind(reader.signal_property, "_Z21npi_fsdb_sig_property22npiFsdbSigPropertyTypePvPi") ||
        !bind(reader.signal_string, "_Z25npi_fsdb_sig_property_str22npiFsdbSigPropertyTypePv") ||
        !bind(reader.create_cursor, "_Z19npi_fsdb_create_vctPv") ||
        !bind(reader.free_cursor, "_Z20npi_fsdb_release_vctPv") ||
        !bind(reader.first, "_Z19npi_fsdb_goto_firstPv") ||
        !bind(reader.next, "_Z18npi_fsdb_goto_nextPv") ||
        !bind(reader.duration, "_Z21npi_fsdb_vct_durationPvPyS0_") ||
        !bind(reader.value_format, "_Z25npi_fsdb_vct_value_formatPvR14npiFsdbValType") ||
        !bind(reader.value, "_Z18npi_fsdb_vct_valuePvP12npiFsdbValue")) return nullptr;
    reader.by_name = reinterpret_cast<decltype(reader.by_name)>(dlsym(lib, "_Z20npi_fsdb_sig_by_namePvPKcS_"));
    reader.seek = reinterpret_cast<decltype(reader.seek)>(dlsym(lib, "_Z18npi_fsdb_goto_timePvy"));
    try {
        const auto file = scan->database.file;
        reader.signals = reader.top_signals(file);
        if (auto top = reader.top_scopes(file)) reader.scopes.push_back(top);
        return scan.release();
    } catch (...) {
        error_text = "Verdi could not open FSDB assertion cursors";
        return nullptr;
    }
}

int wave_fsdb_assertion_page(void* handle, AssertionCB emit, const char* requested_path,
                             void (*scale)(void*, const char*), void* user,
                             uint32_t* unreadable, int* file_complete) {
    auto& scan = *static_cast<AssertionScan*>(handle);
    try {
        scan.database.metadata(scale, user, file_complete);
        scan.reader.read(emit, user, requested_path);
        *unreadable = scan.reader.unreadable;
        return 1;
    } catch (...) {
        error_text = "Verdi could not traverse FSDB assertion outcomes";
        return 0;
    }
}

int wave_fsdb_assertion_metadata(void* handle, void (*scale)(void*, const char*), void* user, int* file_complete) {
    try {
        static_cast<AssertionScan*>(handle)->database.metadata(scale, user, file_complete);
        return 1;
    } catch (...) {
        return 0;
    }
}

int wave_fsdb_assertion_block(void* handle, const char* path, uint64_t first_end, unsigned rows,
                             AssertionCB emit, void* user) {
    auto& scan = *static_cast<AssertionScan*>(handle);
    try {
        return scan.reader.read_block(scan.database.file, path, first_end, rows, emit, user);
    } catch (...) {
        return 0;
    }
}

void wave_fsdb_close_assertions(void* handle) {
    delete static_cast<AssertionScan*>(handle);
}
int wave_fsdb_transactions(const char* home, const char* path, const char* log_directory,
                           TransactionCB emit, TransactionFilterCB filter, StreamCB stream,
                           AttributeCB attr, TransactionFrameCB frame, RelationCB relation,
                           void (*scale)(void*, const char*), void* user, uint32_t* unreadable,
                           int* file_complete, int* truncated, const int64_t* transaction_ids,
                           size_t transaction_id_count,
                           TransactionBlockCB block, const TransactionBlockRange* ranges,
                           size_t range_count, void (*relation_kind)(void*, const char*)) {
    FsdbVerification database;
    if (!database.load(home, path, log_directory)) return 0;
    TransactionReader reader = {};
    if (
        !bind(reader.top, "_Z26npi_fsdb_iter_top_tr_scopePv") ||
        !bind(reader.children, "_Z25npi_fsdb_iter_child_scopePv") ||
        !bind(reader.next_scope, "_Z24npi_fsdb_iter_scope_nextPv") ||
        !bind(reader.stop_scopes, "_Z24npi_fsdb_iter_scope_stopPv") ||
        !bind(reader.streams, "_Z20npi_fsdb_iter_streamPv") ||
        !bind(reader.next_stream, "_Z25npi_fsdb_iter_stream_nextPv") ||
        !bind(reader.stop_streams, "_Z25npi_fsdb_iter_stream_stopPv") ||
        !bind(reader.stream_name, "_Z28npi_fsdb_stream_property_str25npiFsdbStreamPropertyTypePv") ||
        !bind(reader.add, "_Z27npi_fsdb_add_to_stream_listPvS_") ||
        !bind(reader.load, "_Z19npi_fsdb_load_transPv") ||
        !bind(reader.create, "_Z19npi_fsdb_create_trtPv") ||
        !bind(reader.release, "_Z20npi_fsdb_release_trtPv") ||
        !bind(reader.first, "_Z19npi_fsdb_goto_firstPv") ||
        !bind(reader.next, "_Z18npi_fsdb_goto_nextPv") ||
        !bind(reader.id, "_Z15npi_fsdb_trt_idPv") ||
        !bind(reader.label, "_Z17npi_fsdb_trt_namePv") ||
        !bind(reader.time, "_Z17npi_fsdb_trt_timePvPyS0_") ||
        !bind(reader.type, "_Z17npi_fsdb_trt_typePvP14npiFsdbTrtType") ||
        !bind(reader.unfinished, "_Z26npi_fsdb_trt_is_unfinishedPv") ||
        !bind(reader.attr_count, "_Z23npi_fsdb_trt_attr_countPv") ||
        !bind(reader.attr_handle, "_Z17npi_fsdb_trt_attrPvj") ||
        !bind(reader.attr_name, "_Z26npi_fsdb_attr_property_str23npiFsdbAttrPropertyTypePv") ||
        !bind(reader.attr_property, "_Z22npi_fsdb_attr_property23npiFsdbAttrPropertyTypePvPi") ||
        !bind(reader.attr_value, "_Z23npi_fsdb_trt_attr_valuePvjP12npiFsdbValue") ||
        !bind(reader.relations, "_Z22npi_fsdb_iter_relationPv") ||
        !bind(reader.next_relation, "_Z27npi_fsdb_iter_relation_nextPv") ||
        !bind(reader.stop_relations, "_Z27npi_fsdb_iter_relation_stopPv") ||
        !bind(reader.relation_name, "_Z30npi_fsdb_relation_property_str27npiFsdbRelationPropertyTypePv") ||
        !bind(reader.related, "_Z25npi_fsdb_iter_related_trtPvS_22npiFsdbRelationDirType") ||
        !bind(reader.next_related, "_Z22npi_fsdb_iter_trt_nextPv") ||
        !bind(reader.stop_related, "_Z22npi_fsdb_iter_trt_stopPv")) return 0;
    reader.emit = emit;
    reader.filter = filter;
    reader.select_stream = stream;
    reader.attr = attr;
    reader.frame = frame;
    reader.stack_count = reinterpret_cast<decltype(reader.stack_count)>(
        dlsym(lib, "_Z29npi_fsdb_trt_call_stack_countPv20npiFsdbCallStackType"));
    reader.stack_frame = reinterpret_cast<decltype(reader.stack_frame)>(
        dlsym(lib, "_Z23npi_fsdb_trt_call_stackPvjP21npiFsdbCallStackValue20npiFsdbCallStackType"));
    reader.edge = relation;
    reader.user = user;
    database.metadata(scale, user, file_complete);
    reader.create_by_id = reinterpret_cast<decltype(reader.create_by_id)>(
        dlsym(lib, "_Z25npi_fsdb_create_trt_by_idPvx"));
    reader.row_stream = reinterpret_cast<decltype(reader.row_stream)>(
        dlsym(lib, "_Z19npi_fsdb_trt_streamPv"));
    if (*file_complete && reader.create_by_id && reader.row_stream) reader.block = block;
    try {
        if (relation_kind) {
            reader.read_relation_kinds(database.file);
            for (const auto& kind : reader.kinds) relation_kind(user, kind.second.c_str());
            reader.collect(reader.top(database.file));
        } else if (transaction_id_count) {
            if (!reader.create_by_id || !reader.row_stream) {
                error_text = "The configured Verdi SDK cannot read FSDB transactions by ID";
                return 0;
            }
            reader.read_relation_kinds(database.file);
            for (size_t i = 0; i < transaction_id_count && !reader.truncated; ++i)
                reader.read_id(database.file, transaction_ids[i]);
        } else if (ranges) {
            if (!*file_complete || !reader.read_blocks(database.file, ranges, range_count)) {
                error_text = "Could not reuse the FSDB transaction index";
                return 0;
            }
        } else reader.read(database.file);
    } catch (...) {
        error_text = "Verdi could not traverse the FSDB transaction database";
        return 0;
    }
    *unreadable = reader.unreadable;
    *truncated = reader.truncated;
    return 1;
}
int wave_kdb_load(const char* home, const char* dbdir) {
    if(initialized || fsdb_api_users) {error_text="Attach a fresh backend to open a KDB design";return 0;}
    std::string library=std::string(home)+"/share/NPI/lib/linux64/libNPI.so";
    lib=dlopen(library.c_str(),RTLD_NOW|RTLD_GLOBAL);
    if(!lib){error_text=dlerror();return 0;}
    if(!bind(init_api,"_Z8npi_initRiRPPc") || !bind(end_api,"_Z7npi_endv") || !bind(load_api,"_Z15npi_load_designiPPc") ||
       !bind(by_name,"_Z18npi_handle_by_namePKcPv") || !bind(get_str,"_Z11npi_get_striPv") || !bind(get_int,"_Z7npi_getiPv") ||
       !bind(handle_api,"_Z10npi_handleiPv") || !bind(iterate_api,"_Z11npi_iterateiPv") || !bind(scan_api,"_Z8npi_scanPv") || !bind(release_api,"_Z18npi_release_handlePv"))return 0;
    get_value = reinterpret_cast<decltype(get_value)>(dlsym(lib, "_Z13npi_get_valuePvR8npiValueb"));
    char executable[4096]={};
    auto length=readlink("/proc/self/exe",executable,sizeof(executable)-1);
    if(length<0){error_text="Cannot resolve native executable path";return 0;}
    std::vector<std::string> args={executable, "-nologo", "-dbdir", dbdir};
    std::vector<char*> raw;for(auto& arg:args)raw.push_back(&arg[0]);raw.push_back(nullptr);
    int argc=args.size();char** argv=raw.data();
    if(!init_api(argc,argv)) {error_text="npi_init failed; see NPI diagnostics/license configuration";fflush(stdout);return 0;}
    initialized=true;
    if(!load_api(argc,argv)){error_text="npi_load_design failed; select the VCS simv.daidir containing a matching KDB";fflush(stdout);return 0;}
    fflush(stdout);return 1;
}
int wave_kdb_resolve(const char* fullname, LocationCB cb, void* user) {
    if(!initialized){error_text="No KDB attached";return 0;}
    OwnedNpiHandle object(by_name(fullname, nullptr));
    const std::string path(fullname);
    if (object && (get_int(npiType, object.get()) != npiVhSig ||
                   vhdl_name_equal(property(npiFullName, object.get()), path))) {
        emit(object.get(), cb, user);
        fflush(stdout);
        return 1;
    }
    for (size_t boundary = path.find_last_of(".["); boundary != std::string::npos && boundary > 0;
         boundary = path.find_last_of(".[", boundary - 1)) {
        const auto prefix = path.substr(0, boundary);
        OwnedNpiHandle signal(by_name(prefix.c_str(), nullptr));
        if (!signal || get_int(npiType, signal.get()) != npiVhSig ||
            !vhdl_name_equal(property(npiFullName, signal.get()), prefix)) continue;
        if (emit_vhdl_member(signal.get(), path, boundary, cb, user)) {
            fflush(stdout);
            return 1;
        }
        break;
    }
    error_text = "KDB object not found: " + path;
    return 0;
}
int wave_kdb_packed_struct(const char* fullname, void (*cb)(void*, const char*, int), void* user) {
    if (!initialized) return 0;
    auto object = by_name(fullname, nullptr);
    if (!object) return 0;
    const int width = get_int(npiSize, object);
    auto type = get_int(npiType, object) == npiStructVar ? handle_api(npiTypespec, object) : nullptr;
    std::vector<PackedStructLeaf> leaves;
    bool valid = width > 0 && width <= 4096 && packed_struct_leaves(type, fullname, "", 0, leaves);
    if (type) release_api(type);
    release_api(object);
    if (!valid) return 0;
    int total = 0;
    for (const auto& leaf : leaves) total += leaf.width;
    if (total != width) return 0;
    for (const auto& leaf : leaves) cb(user, leaf.path.c_str(), leaf.width);
    return 1;
}
int wave_kdb_interface_member(const char* fullname, LocationCB cb, void* user) {
    if (!initialized) { error_text = "No KDB attached"; return 0; }
    auto reference = by_name(fullname, nullptr);
    // NPI can enumerate port selections with negative indices that its name lookup omits.
    if (!reference) reference = modport_port_by_name(fullname);
    if (!reference) return 1;
    npiHandle actual = nullptr, expression = nullptr;
    int kind = get_int(npiType, reference);
    if (kind == npiRefObj)
        actual = handle_api(npiActual, reference);
    auto port = kind == npiMpPort ? reference : actual;
    auto member = port;
    npiHandle selected = nullptr;
    int range[2] = {};
    if (port && get_int(npiType, port) == npiMpPort) {
        expression = handle_api(npiExpr, port);
        if (expression && is_concat(expression)) {
            const auto file = property(npiFile, port);
            const int line = get_int(npiLineNo, port);
            auto parts = modport_concat(expression);
            for (const auto& part : parts) {
                const AliasSource alias = {
                    file.c_str(), line, part.width, get_int(npiType, part.member) == npiBitVar
                };
                emit(part.member, cb, user, part.selected ? part.range : nullptr, &alias);
            }
            release_parts(parts);
            member = nullptr;
        } else {
            if (expression) selected = fixed_selection(expression, range, true);
            member = selected ? selected : expression;
        }
    }
    if (member && interface_storage(member))
        emit(member, cb, user, selected ? range : nullptr);
    if (selected) release_api(selected);
    if (expression) release_api(expression);
    if (actual) release_api(actual);
    release_api(reference);
    fflush(stdout);
    return 1;
}
int wave_kdb_interface_users(const char* fullname, LocationCB cb, void* user) {
    if (!initialized) { error_text = "No KDB attached"; return 0; }
    auto member = by_name(fullname, nullptr);
    if (!member) return 1;
    int remaining = 4096;
    auto scope = handle_api(npiScope, member);
    if (scope && get_int(npiType, scope) == npiInterface) {
        auto modports = iterate_api(npiModport, scope);
        if (modports) while (auto modport = scan_api(modports)) {
            auto ports = iterate_api(npiMpPort, modport);
            if (ports) while (auto port = scan_api(ports)) {
                auto expression = handle_api(npiExpr, port);
                if (expression) {
                    int range[2] = {};
                    npiHandle selected = nullptr;
                    bool uses_member = false;
                    if (is_concat(expression)) {
                        auto parts = modport_concat(expression);
                        for (const auto& part : parts)
                            if (property(npiFullName, part.member) == fullname) {
                                uses_member = true;
                                break;
                            }
                        release_parts(parts);
                    } else {
                        selected = fixed_selection(expression, range, true);
                        uses_member = property(npiFullName, selected ? selected : expression) == fullname;
                    }
                    if (uses_member) {
                        auto refs = iterate_api(npiRefObj, port);
                        if (refs) while (auto ref = scan_api(refs)) {
                            emit(ref, cb, user, selected ? range : nullptr);
                            release_api(ref);
                            if (--remaining == 0) { release_api(refs); break; }
                        }
                    }
                    if (selected) release_api(selected);
                    release_api(expression);
                }
                release_api(port);
                if (remaining == 0) { release_api(ports); break; }
            }
            release_api(modport);
            if (remaining == 0) { release_api(modports); break; }
        }
    }
    if (scope) release_api(scope);
    release_api(member);
    fflush(stdout);
    if (remaining == 0) error_text = "KDB interface scan exceeded its relation budget";
    return remaining > 0;
}
int wave_kdb_signals(const char* fullname, void (*cb)(void*, const char*), void* user) {
    if (!initialized) {
        error_text = "No KDB attached";
        return 0;
    }
    auto scope = by_name(fullname, nullptr);
    if (!scope) {
        error_text = "KDB scope not found";
        return 0;
    }
    int remaining = 16384;
    for (int type : {npiNet, npiVariables}) {
        if (auto iterator = iterate_api(type, scope)) {
            while (auto signal = scan_api(iterator)) {
                const auto name = property(npiName, signal);
                release_api(signal);
                if (!name.empty()) cb(user, name.c_str());
                if (--remaining == 0) {
                    release_api(iterator);
                    release_api(scope);
                    error_text = "KDB declaration scan exceeded its limit";
                    return 0;
                }
            }
        }
    }
    release_api(scope);
    return 1;
}
int wave_kdb_children(const char* fullname, int all, LocationCB cb, void* user) {
    if(!initialized){error_text="No KDB attached";return 0;}
    npiHandle scope=std::strlen(fullname)?by_name(fullname,nullptr):nullptr;
    if(std::strlen(fullname)&&!scope){error_text="KDB scope not found";return 0;}
    int count=0;
    for(int type:{scope?npiInternalScope:npiInstance}){
        auto iterator=iterate_api(type,scope);if(!iterator)continue;
        while(auto h=scan_api(iterator)){
            int kind=get_int(npiType,h);
            if(all || design_type(kind) || (generated_type(kind)&&contains_design(h))) {
                emit_summary(h,cb,user);++count;
            }
            release_api(h);if(count>=1500){release_api(iterator);break;}
        }
        if(count>=1500)break;
    }
    if(scope)release_api(scope);fflush(stdout);return count+1;
}
int wave_kdb_instances(const char* module, LocationCB cb, void* user) {
    if(!initialized){error_text="No KDB attached";return 0;}
    if(!instances_indexed){index_instances(nullptr);instances_indexed=true;}
    auto found=instances.find(module);if(found!=instances.end())for(const auto& row:found->second)
    {
        auto h=by_name(row.fullname.c_str(),nullptr);if(!h)continue;
        auto file=property(npiDefFile,h);int line=get_int(npiDefLineNo,h);
        cb(user,row.fullname.c_str(),row.kind.c_str(),"",0,row.module.c_str(),file.c_str(),line,row.fullname.c_str(),nullptr,nullptr,nullptr);release_api(h);
    }
    fflush(stdout);return 1;
}
int wave_kdb_module_sources(void (*callback)(void*, const char*), void* user) {
    if (!initialized) { error_text = "No KDB attached"; return 0; }
    if (!instances_indexed) {
        index_instances(nullptr);
        instances_indexed = true;
    }
    std::set<std::string> files;
    for (const auto& entry : instances) {
        for (const auto& row : entry.second) {
            auto handle = by_name(row.fullname.c_str(), nullptr);
            if (!handle) continue;
            std::string file;
            if (definition_owner(handle)) file = property(npiDefFile, handle);
            release_api(handle);
            if (file.empty()) continue;
            files.insert(std::move(file));
            break;
        }
    }
    for (const auto& file : files) callback(user, file.c_str());
    fflush(stdout);
    return 1;
}
int wave_kdb_parent(const char* fullname, LocationCB cb, void* user) {
    if(!initialized){error_text="No KDB attached";return 0;}
    auto h=by_name(fullname,nullptr);if(!h){error_text="KDB object not found";return 0;}
    auto parent=handle_api(npiScope,h);if(parent){emit(parent,cb,user);release_api(parent);}
    release_api(h);fflush(stdout);return 1;
}
int wave_kdb_ports(const char* instance, PortDeclarationCB declaration, PortLinkCB link,
                   PortGapCB gap, PortExpressionCB expression, void* user) {
    if (!initialized) { error_text = "No KDB attached"; return 0; }
    auto scope = by_name(instance, nullptr);
    if (!scope) { error_text = "KDB module not found"; return 0; }
    int remaining = 4096;
    const int kind = get_int(npiType, scope);
    if (kind == npiModule)
        emit_port_links(scope, declaration, link, gap, expression, user, remaining);
    if (kind == npiModule || generated_type(kind))
        emit_child_port_links(scope, declaration, link, gap, expression, user, remaining);
    release_api(scope);
    fflush(stdout);
    return remaining > 0 ? 1 : 2;
}
void wave_kdb_close(){if(initialized){end_api();initialized=false;}fflush(stdout);}
}
