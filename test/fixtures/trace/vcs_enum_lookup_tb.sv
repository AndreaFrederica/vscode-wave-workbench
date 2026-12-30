// SPDX-License-Identifier: MPL-2.0
package trace_operations;
  typedef enum logic [2:0] { ADD, SUB, SHIFT, MOVE } op_t;
  typedef enum logic [1:0] { ALU, BARREL, OTHER } unit_t;
  typedef enum logic [1:0] { I8, I16, I32, I64 } fmt_t;
  typedef struct packed { int unsigned exp; int unsigned mant; } encoding_t;
  localparam int NUM_OPS = 4;
  localparam encoding_t [0:NUM_OPS-1] LAYOUT = '{
    '{8, 23}, '{11, 52}, '{5, 10}, '{5, 2}
  };
  function automatic int unsigned layout_width(op_t op);
    return LAYOUT[op].exp + LAYOUT[op].mant + 1;
  endfunction
  function automatic int unsigned exponent_bits(op_t op);
    return LAYOUT[op].exp;
  endfunction
  function automatic int unsigned format_bias(op_t op);
    return unsigned'(2**(LAYOUT[op].exp-1)-1);
  endfunction
  function automatic int unsigned int_width(fmt_t fmt);
    unique case (fmt)
      I8:  return 8;
      I16: return 16;
      I32: return 32;
      I64: return 64;
      default: begin
        if (!$isunknown(fmt)) $fatal(1, "Invalid format");
        return I8;
      end
    endcase
  endfunction
  function automatic unit_t unit_for(op_t op);
    unique case (op)
      ADD, SUB: return ALU;
      SHIFT:    return BARREL;
      default:  return OTHER;
    endcase
  endfunction
  function automatic unit_t with_effect(op_t op);
    case (op)
      ADD: return ALU;
      default: begin
        $display("other operation");
        return OTHER;
      end
    endcase
  endfunction
endpackage

module enum_lookup_tb;
  import trace_operations::*;
  logic [2:0] ready;
  op_t op;
  fmt_t fmt;
  wire q, unsafe_q;
  wire [1:0] selected;
  wire [31:0] width, bias, limit, integer_width;
  assign integer_width = int_width(fmt);
  assign width = layout_width(op);
  assign bias = trace_operations::format_bias(op);
  assign limit = 2**trace_operations::exponent_bits(op)-1;
  assign q = ready[trace_operations::unit_for(op)];
  assign selected = unit_for(op);
  assign unsafe_q = ready[trace_operations::with_effect(op)];
  initial begin
    fmt = I8;
    #1 fmt = I16;
    #1 fmt = I32;
    #1 fmt = I64;
    #1 fmt = fmt_t'(2'bxz);
    #2 fmt = I8;
    #1 fmt = fmt_t'(2'bz1);
  end
  initial begin
`ifdef WITH_FSDB
    if ($test$plusargs("dumpFSDB")) begin
      $fsdbDumpfile("live.fsdb");
      $fsdbDumpvars(0, enum_lookup_tb);
    end else
`endif
    begin
      $dumpfile("live.vcd");
      $dumpvars(0, enum_lookup_tb);
    end
    ready = 3'b101;
    op = ADD;
    #1 op = SUB;
    #1 op = SHIFT;
    #1 op = MOVE;
    #1 op = op_t'(3'bxxz);
    #1 ready = 3'b001;
    #1 op = ADD;
    #1 op = op_t'(3'd7);
    #1 $finish;
  end
endmodule
