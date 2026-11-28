// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module x_pessimism_tb;
  logic a = 0, b = 0, sel = 0, hidden = 0;
  logic [1:0] word_in = 0;
  wire cancel_xor, cancel_and, cancel_or, reconvergent, genuine, undumped, z_input;
  wire mux_invariant, multiple;
  wire [1:0] partial, cancel_vector;
  wire path_a, path_not_a, path_b, reconverges, independent, reconverges_twice;
  wire out_missing_branch, hidden_branch;
  wire [1:0] parallel_partial;
  assign cancel_xor = a ^ a;
  assign cancel_and = a & ~a;
  assign cancel_or = a | ~a;
  assign reconvergent = sel ? a : ~a;
  assign genuine = a ^ b;
  assign undumped = a ^ hidden;
  assign partial = {a ^ a, a ^ b};
  assign cancel_vector = word_in ^ word_in;
  assign z_input = b ^ b;
  assign mux_invariant = sel ? ~sel : 1'b0;
  assign multiple = a ^ a;
  assign multiple = 1'b0;
  assign path_a = a;
  assign path_not_a = ~a;
  assign path_b = sel;
  assign reconverges = path_a ^ path_not_a;
  assign independent = path_a ^ path_b;
  assign reconverges_twice = reconverges ^ path_not_a ^ path_a;
  assign parallel_partial = {reconverges, independent};
  assign hidden_branch = ~a;
  assign out_missing_branch = path_a ^ hidden_branch;
  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, a, b, sel, word_in, cancel_xor, cancel_and, cancel_or,
      reconvergent, genuine, undumped, partial, cancel_vector, z_input, mux_invariant, multiple);
    $dumpvars(0, path_a, path_not_a, path_b, reconverges, independent, reconverges_twice,
      parallel_partial, out_missing_branch);
`ifdef FSDB
    $fsdbDumpfile("trace.fsdb");
    $fsdbDumpvars(0, x_pessimism_tb);
`endif
    #4 if ($test$plusargs("ZERO")) a = 0;
       else if ($test$plusargs("ONE")) a = 1;
       else a = 1'bx;
    #1 begin
      if ($test$plusargs("ZERO")) begin sel = 0; word_in = 2'b01; end
      else if ($test$plusargs("ONE")) begin sel = 1; word_in = 2'b11; end
      else begin sel = 1'bx; word_in = 2'bx1; end
      b = 1'bz;
    end
    #1 $finish;
  end
endmodule
